//! Turns what the computer plays into what a meeting record needs: one channel, 16 kHz, 16 bit.

const RATE: f64 = 16_000.0;
/// 80 ms, the size that the page works with.
const FRAME_BYTES: usize = 2_560;
/// How many output samples the filter looks to each side.
const REACH: f64 = 8.0;
/// Where the filter ends, as a part of the highest tone that 16 kHz can carry.
const CUT: f64 = 0.9;
const STEPS: usize = 256;

pub struct SoundShrinker {
    /// Input samples per output sample.
    step: f64,
    kernel: Vec<f32>,
    waiting: Vec<f32>,
    /// The middle of the next output sample, counted in `waiting`.
    next: f64,
    frame: Vec<u8>,
}

impl SoundShrinker {
    pub fn new(rate: f64) -> Self {
        let step = rate / RATE;
        let kernel: Vec<f64> = (0..=(REACH as usize * STEPS))
            .map(|index| {
                let at = index as f64 / STEPS as f64;
                let turn = std::f64::consts::PI * at;
                let wave = if index == 0 {
                    CUT
                } else {
                    (turn * CUT).sin() / turn
                };
                let edge = std::f64::consts::PI * at / REACH;
                wave * (0.42 + 0.5 * edge.cos() + 0.08 * (2.0 * edge).cos())
            })
            .collect();
        let reach = REACH * step;
        Self {
            step,
            kernel: kernel
                .into_iter()
                .map(|value| (value / step) as f32)
                .collect(),
            waiting: vec![0.0; reach.ceil() as usize],
            next: reach.ceil(),
            frame: Vec::with_capacity(FRAME_BYTES),
        }
    }

    /// Takes samples of one channel and gives every frame that is full.
    pub fn push(&mut self, samples: impl Iterator<Item = f32>, mut full: impl FnMut(Vec<u8>)) {
        self.waiting.extend(samples);
        let reach = REACH * self.step;
        while self.next + reach < self.waiting.len() as f64 {
            let first = (self.next - reach).ceil().max(0.0) as usize;
            let last = (self.next + reach).floor() as usize;
            let sum: f32 = self.waiting[first..=last]
                .iter()
                .enumerate()
                .map(|(offset, sample)| {
                    let away = ((first + offset) as f64 - self.next).abs() / self.step;
                    sample
                        * self.kernel
                            [((away * STEPS as f64).round() as usize).min(self.kernel.len() - 1)]
                })
                .sum();
            let sample = (sum.clamp(-1.0, 1.0) * f32::from(i16::MAX)) as i16;
            self.frame.extend_from_slice(&sample.to_le_bytes());
            if self.frame.len() == FRAME_BYTES {
                full(std::mem::replace(
                    &mut self.frame,
                    Vec::with_capacity(FRAME_BYTES),
                ));
            }
            self.next += self.step;
        }
        let done = ((self.next - reach).floor().max(0.0) as usize).min(self.waiting.len());
        self.waiting.drain(..done);
        self.next -= done as f64;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// How loud a tone is afterwards, and how many samples came out of one second.
    fn after(rate: f64, tone: f64) -> (f64, usize) {
        let mut shrinker = SoundShrinker::new(rate);
        let samples: Vec<f32> = (0..rate as usize)
            .map(|index| (0.5 * (std::f64::consts::TAU * tone * index as f64 / rate).sin()) as f32)
            .collect();
        let mut out = Vec::new();
        for part in samples.chunks(512) {
            shrinker.push(part.iter().copied(), |frame| {
                assert_eq!(frame.len(), FRAME_BYTES);
                out.extend(
                    frame
                        .chunks(2)
                        .map(|pair| f64::from(i16::from_le_bytes([pair[0], pair[1]])) / 32_767.0),
                );
            });
        }
        let middle = &out[2_000..12_000];
        let power = middle.iter().map(|value| value * value).sum::<f64>() / middle.len() as f64;
        ((power * 2.0).sqrt(), out.len())
    }

    #[test]
    fn keeps_voices_and_drops_what_would_turn_into_noise() {
        for rate in [44_100.0, 48_000.0, 96_000.0] {
            for tone in [200.0, 1_000.0, 5_000.0] {
                let (loud, _) = after(rate, tone);
                assert!((loud - 0.5).abs() < 0.02, "{tone} Hz at {rate}: {loud}");
            }
            for tone in [9_500.0, 13_000.0, 20_000.0] {
                let (loud, _) = after(rate, tone);
                assert!(loud < 0.005, "{tone} Hz at {rate}: {loud}");
            }
        }
    }

    #[test]
    fn keeps_time() {
        for rate in [16_000.0, 24_000.0, 44_100.0, 48_000.0] {
            let (_, count) = after(rate, 440.0);
            assert_eq!(count, 12 * FRAME_BYTES / 2, "at {rate}");
        }
    }
}
