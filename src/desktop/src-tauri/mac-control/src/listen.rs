//! Hears what this Mac plays, whichever app plays it. Apple's name for this is a tap, and it needs macOS 14.2.

use crate::sound::SoundShrinker;
use block2::RcBlock;
use dispatch2::{DispatchQueue, DispatchRetained};
use objc2::msg_send;
use objc2::rc::{autoreleasepool, Allocated, Retained};
use objc2::runtime::{AnyClass, AnyObject};
use objc2_core_audio::{
    kAudioAggregateDeviceIsPrivateKey, kAudioAggregateDeviceNameKey,
    kAudioAggregateDeviceTapListKey, kAudioAggregateDeviceUIDKey,
    kAudioDevicePropertyDeviceIsRunningSomewhere, kAudioHardwarePropertyDefaultOutputDevice,
    kAudioHardwarePropertyTranslatePIDToProcessObject, kAudioObjectPropertyElementMain,
    kAudioObjectPropertyScopeGlobal, kAudioObjectSystemObject, kAudioSubTapDriftCompensationKey,
    kAudioSubTapUIDKey, kAudioTapPropertyFormat, AudioDeviceCreateIOProcIDWithBlock,
    AudioDeviceDestroyIOProcID, AudioDeviceIOProcID, AudioDeviceStart, AudioDeviceStop,
    AudioHardwareCreateAggregateDevice, AudioHardwareDestroyAggregateDevice,
    AudioObjectGetPropertyData, AudioObjectID, AudioObjectPropertyAddress,
};
use objc2_core_audio_types::{
    kAudioFormatFlagIsFloat, AudioBufferList, AudioStreamBasicDescription, AudioTimeStamp,
};
use objc2_core_foundation::CFDictionary;
use objc2_foundation::{NSArray, NSDictionary, NSNumber, NSString, NSUUID};
use std::cell::RefCell;
use std::ffi::{c_void, CStr};
use std::ptr::NonNull;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::sync::Arc;
use std::time::Duration;

type Sink = Arc<dyn Fn(Vec<u8>) + Send + Sync>;
type CreateTap = unsafe extern "C-unwind" fn(*const AnyObject, *mut AudioObjectID) -> i32;
type DestroyTap = unsafe extern "C-unwind" fn(AudioObjectID) -> i32;

const LOOK_AGAIN: Duration = Duration::from_secs(2);
/// Looks in a row without any sound arriving, although something plays.
const MISSED_LOOKS: u32 = 4;

/// Goes on until it is dropped.
pub struct Listening {
    stop: Sender<()>,
    thread: Option<std::thread::JoinHandle<()>>,
}

impl Drop for Listening {
    fn drop(&mut self) {
        let _ = self.stop.send(());
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

/// `sound` gets frames of 80 ms. While nothing plays there may be none. Without permission macOS gives silence.
pub fn listen(sound: impl Fn(Vec<u8>) + Send + Sync + 'static) -> Result<Listening, &'static str> {
    let sound: Sink = Arc::new(sound);
    let (stop, stopped) = channel::<()>();
    let (tell, told) = channel::<Result<(), &'static str>>();
    let thread = std::thread::Builder::new()
        .name("computer-sound".into())
        .spawn(move || {
            let mut tap = match autoreleasepool(|_| Tap::open(sound.clone())) {
                Ok(tap) => Some(tap),
                Err(problem) => {
                    let _ = tell.send(Err(problem));
                    return;
                }
            };
            let _ = tell.send(Ok(()));
            while let Err(RecvTimeoutError::Timeout) = stopped.recv_timeout(LOOK_AGAIN) {
                // Headphones come and go, and a tap does not follow by itself.
                if tap.as_mut().is_none_or(Tap::is_stale) {
                    drop(tap.take());
                    tap = autoreleasepool(|_| Tap::open(sound.clone())).ok();
                }
            }
            drop(tap);
        })
        .map_err(|_| "failed")?;
    told.recv().unwrap_or(Err("failed"))?;
    Ok(Listening {
        stop,
        thread: Some(thread),
    })
}

#[derive(PartialEq)]
struct Surroundings {
    output: Option<AudioObjectID>,
    own: Option<AudioObjectID>,
}

impl Surroundings {
    fn now() -> Self {
        let pid = std::process::id() as i32;
        Self {
            output: read(
                system(),
                kAudioHardwarePropertyDefaultOutputDevice,
                None::<&i32>,
            ),
            // Only known once this app has used sound itself. Hints that Alook reads out are not part of the meeting.
            own: read(
                system(),
                kAudioHardwarePropertyTranslatePIDToProcessObject,
                Some(&pid),
            )
            .filter(|id| *id != 0),
        }
    }
}

struct Tap {
    around: Surroundings,
    rate: f64,
    tap: AudioObjectID,
    device: AudioObjectID,
    process: AudioDeviceIOProcID,
    destroy: DestroyTap,
    calls: Arc<AtomicU64>,
    seen: u64,
    missed: u32,
    _queue: DispatchRetained<DispatchQueue>,
}

impl Tap {
    fn open(sound: Sink) -> Result<Self, &'static str> {
        // Looked up while running, because Alook also starts on a macOS without them.
        let class = AnyClass::get(c"CATapDescription").ok_or("unsupported")?;
        let create: CreateTap = unsafe {
            std::mem::transmute(symbol(c"AudioHardwareCreateProcessTap").ok_or("unsupported")?)
        };
        let destroy: DestroyTap = unsafe {
            std::mem::transmute(symbol(c"AudioHardwareDestroyProcessTap").ok_or("unsupported")?)
        };

        let around = Surroundings::now();
        let left_out: Vec<Retained<NSNumber>> =
            around.own.iter().map(|id| NSNumber::new_u32(*id)).collect();
        let left_out = NSArray::from_retained_slice(&left_out);
        let name = NSString::from_str("Alook meeting");
        let description: Retained<AnyObject> = unsafe {
            let empty: Allocated<AnyObject> = msg_send![class, alloc];
            let description: Option<Retained<AnyObject>> =
                msg_send![empty, initMonoGlobalTapButExcludeProcesses: &*left_out];
            let description = description.ok_or("failed")?;
            let _: () = msg_send![&*description, setName: &*name];
            let _: () = msg_send![&*description, setPrivate: true];
            description
        };
        let uid: Retained<NSUUID> = unsafe { msg_send![&*description, UUID] };

        // From here on dropping it cleans up, whatever goes wrong.
        let mut open = Self {
            around,
            rate: 0.0,
            tap: 0,
            device: 0,
            process: None,
            destroy,
            calls: Arc::default(),
            seen: 0,
            missed: 0,
            _queue: DispatchQueue::new("ai.alook.computer-sound", None),
        };
        done(unsafe { create(&*description, &mut open.tap) })?;
        let format: AudioStreamBasicDescription =
            read(open.tap, kAudioTapPropertyFormat, None::<&i32>).ok_or("failed")?;
        if format.mFormatFlags & kAudioFormatFlagIsFloat == 0
            || format.mBitsPerChannel != 32
            || format.mSampleRate < 8_000.0
        {
            return Err("failed");
        }
        open.rate = format.mSampleRate;

        let yes = NSNumber::new_bool(true);
        let tap = dictionary(&[
            (kAudioSubTapUIDKey, &uid.UUIDString()),
            (kAudioSubTapDriftCompensationKey, &yes),
        ]);
        let taps = NSArray::from_retained_slice(&[tap]);
        let device = dictionary(&[
            (kAudioAggregateDeviceNameKey, &name),
            (kAudioAggregateDeviceUIDKey, &NSUUID::new().UUIDString()),
            (kAudioAggregateDeviceIsPrivateKey, &yes),
            (kAudioAggregateDeviceTapListKey, &taps),
        ]);
        // The two dictionary types are the same object for macOS.
        let device: &CFDictionary = unsafe { &*(Retained::as_ptr(&device).cast()) };
        done(unsafe {
            AudioHardwareCreateAggregateDevice(device, NonNull::from(&mut open.device))
        })?;

        let calls = open.calls.clone();
        let shrinker = RefCell::new(SoundShrinker::new(open.rate));
        let block = RcBlock::new(
            move |_: NonNull<AudioTimeStamp>,
                  input: NonNull<AudioBufferList>,
                  _: NonNull<AudioTimeStamp>,
                  _: NonNull<AudioBufferList>,
                  _: NonNull<AudioTimeStamp>| {
                calls.fetch_add(1, Ordering::Relaxed);
                // A serial queue calls this, so nothing else holds it.
                let Ok(mut shrinker) = shrinker.try_borrow_mut() else {
                    return;
                };
                unsafe { shrinker.push(one_channel(input), |frame| sound(frame)) };
            },
        );
        done(unsafe {
            AudioDeviceCreateIOProcIDWithBlock(
                NonNull::from(&mut open.process),
                open.device,
                Some(&open._queue),
                RcBlock::as_ptr(&block),
            )
        })?;
        done(unsafe { AudioDeviceStart(open.device, open.process) })?;
        Ok(open)
    }

    fn is_stale(&mut self) -> bool {
        let format: Option<AudioStreamBasicDescription> =
            read(self.tap, kAudioTapPropertyFormat, None::<&i32>);
        if Surroundings::now() != self.around
            || format.is_none_or(|format| format.mSampleRate != self.rate)
        {
            return true;
        }
        let calls = self.calls.load(Ordering::Relaxed);
        let playing = self.around.output.and_then(|output| {
            read::<u32, i32>(output, kAudioDevicePropertyDeviceIsRunningSomewhere, None)
        });
        self.missed = if calls == self.seen && playing == Some(1) {
            self.missed + 1
        } else {
            0
        };
        self.seen = calls;
        self.missed >= MISSED_LOOKS
    }
}

impl Drop for Tap {
    fn drop(&mut self) {
        unsafe {
            if self.device != 0 {
                if self.process.is_some() {
                    AudioDeviceStop(self.device, self.process);
                    AudioDeviceDestroyIOProcID(self.device, self.process);
                }
                AudioHardwareDestroyAggregateDevice(self.device);
            }
            if self.tap != 0 {
                (self.destroy)(self.tap);
            }
        }
    }
}

/// The mean of all channels, sample by sample.
unsafe fn one_channel<'a>(list: NonNull<AudioBufferList>) -> impl Iterator<Item = f32> + 'a {
    let list = list.as_ptr();
    let buffers = std::slice::from_raw_parts(
        std::ptr::addr_of!((*list).mBuffers).cast::<objc2_core_audio_types::AudioBuffer>(),
        (*list).mNumberBuffers as usize,
    );
    let parts: Vec<(&'a [f32], usize)> = buffers
        .iter()
        .filter(|buffer| !buffer.mData.is_null() && buffer.mNumberChannels > 0)
        .map(|buffer| {
            (
                std::slice::from_raw_parts(
                    buffer.mData.cast::<f32>(),
                    buffer.mDataByteSize as usize / 4,
                ),
                buffer.mNumberChannels as usize,
            )
        })
        .collect();
    let count = parts
        .iter()
        .map(|(samples, channels)| samples.len() / channels)
        .min()
        .unwrap_or(0);
    let channels: usize = parts.iter().map(|(_, channels)| channels).sum();
    (0..count).map(move |index| {
        let sum: f32 = parts
            .iter()
            .map(|(samples, channels)| {
                samples[index * channels..(index + 1) * channels]
                    .iter()
                    .sum::<f32>()
            })
            .sum();
        sum / channels as f32
    })
}

fn system() -> AudioObjectID {
    kAudioObjectSystemObject as AudioObjectID
}

fn done(status: i32) -> Result<(), &'static str> {
    if status == 0 {
        Ok(())
    } else {
        Err("failed")
    }
}

/// `Value` must be the plain C type that macOS writes for this property.
fn read<Value: Copy, Question>(
    object: AudioObjectID,
    property: u32,
    question: Option<&Question>,
) -> Option<Value> {
    let address = AudioObjectPropertyAddress {
        mSelector: property,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain,
    };
    let mut value = std::mem::MaybeUninit::<Value>::zeroed();
    let mut size = std::mem::size_of::<Value>() as u32;
    let (asked, asked_size) = question.map_or((std::ptr::null(), 0), |question| {
        (
            std::ptr::from_ref(question).cast::<c_void>(),
            std::mem::size_of::<Question>() as u32,
        )
    });
    let status = unsafe {
        AudioObjectGetPropertyData(
            object,
            NonNull::from(&address),
            asked_size,
            asked,
            NonNull::from(&mut size),
            NonNull::from(&mut value).cast(),
        )
    };
    (status == 0 && size as usize == std::mem::size_of::<Value>())
        .then(|| unsafe { value.assume_init() })
}

fn dictionary(entries: &[(&CStr, &AnyObject)]) -> Retained<NSDictionary<NSString, AnyObject>> {
    let keys: Vec<Retained<NSString>> = entries
        .iter()
        .map(|(key, _)| NSString::from_str(&key.to_string_lossy()))
        .collect();
    let keys: Vec<&NSString> = keys.iter().map(|key| &**key).collect();
    let values: Vec<&AnyObject> = entries.iter().map(|(_, value)| *value).collect();
    NSDictionary::from_slices(&keys, &values)
}

fn symbol(name: &CStr) -> Option<*mut c_void> {
    let found = unsafe { libc::dlsym(libc::RTLD_DEFAULT, name.as_ptr()) };
    (!found.is_null()).then_some(found)
}
