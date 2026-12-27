import type { CallLanguage } from "@alook/shared/call-text"

export type CallSpeechError = "denied" | "network" | "unavailable"

export type CallSpeechEvents = {
  onListening: () => void
  onPartial: (text: string) => void
  onFinal: (text: string) => void
  onError: (code: CallSpeechError) => void
  /** The phone app left the screen and lost the microphone. */
  onStopped: () => void
}

export type CallSpeech = {
  listen: (language: CallLanguage) => void
  pause: () => void
  /** Resolves when the text was read, stopped, or could not be read. */
  speak: (text: string, language: CallLanguage) => Promise<void>
  hush: () => void
  end: () => void
}

type NativeBridge = { postMessage: (message: string) => void; onmessage: ((event: { data: string }) => void) | null }

type RecognitionResult = { isFinal: boolean; 0?: { transcript: string } }
type Recognition = {
  lang: string
  continuous: boolean
  interimResults: boolean
  onstart: (() => void) | null
  onresult: ((event: { resultIndex: number; results: ArrayLike<RecognitionResult> }) => void) | null
  onerror: ((event: { error: string }) => void) | null
  onend: (() => void) | null
  start: () => void
  abort: () => void
}

type SpeechWindow = Window & {
  alookCallSpeech?: NativeBridge
  SpeechRecognition?: new () => Recognition
  webkitSpeechRecognition?: new () => Recognition
}

const QUICK_END_MS = 1_000
const MAX_QUICK_ENDS = 5
const errorCodes: Record<string, CallSpeechError> = {
  "not-allowed": "denied",
  "service-not-allowed": "unavailable",
  "audio-capture": "denied",
  network: "network",
  "language-not-supported": "unavailable",
}

export function createCallSpeech(events: CallSpeechEvents): CallSpeech {
  const bridge = (window as SpeechWindow).alookCallSpeech
  return bridge ? createNativeSpeech(bridge, events) : createBrowserSpeech(events)
}

function createNativeSpeech(bridge: NativeBridge, events: CallSpeechEvents): CallSpeech {
  function post(message: Record<string, unknown>) {
    try {
      bridge.postMessage(JSON.stringify(message))
    } catch {
      if (message.type === "listen") events.onError("unavailable")
      if (message.type === "speak") finish()
    }
  }
  let speaking: { id: number; done: () => void } | null = null
  let nextId = 1
  const finish = () => { const current = speaking; speaking = null; current?.done() }
  bridge.onmessage = ({ data }) => {
    const message = JSON.parse(data) as { type: string; text?: string; code?: CallSpeechError; id?: number }
    if (message.type === "listening") events.onListening()
    else if (message.type === "partial") events.onPartial(message.text ?? "")
    else if (message.type === "final") events.onFinal(message.text ?? "")
    else if (message.type === "error") events.onError(message.code ?? "unavailable")
    else if (message.type === "spoken" && message.id === speaking?.id) finish()
    else if (message.type === "stopped") { finish(); events.onStopped() }
  }
  return {
    listen: (lang) => post({ type: "listen", lang }),
    pause: () => post({ type: "pause" }),
    speak: (text, lang) => new Promise((done) => {
      finish()
      speaking = { id: nextId++, done }
      post({ type: "speak", id: speaking.id, text, lang })
    }),
    hush: () => { post({ type: "hush" }); finish() },
    end: () => { bridge.onmessage = null; finish(); post({ type: "end" }) },
  }
}

function startError(error: unknown): CallSpeechError {
  return error instanceof DOMException && (error.name === "NotAllowedError" || error.name === "SecurityError") ? "denied" : "unavailable"
}

function createBrowserSpeech(events: CallSpeechEvents): CallSpeech {
  const { SpeechRecognition, webkitSpeechRecognition } = window as SpeechWindow
  const Recognizer = SpeechRecognition ?? webkitSpeechRecognition
  let active: Recognition | null = null
  let finishSpeaking: (() => void) | null = null

  function stop() {
    const previous = active
    active = null
    previous?.abort()
  }

  function listen(language: CallLanguage) {
    stop()
    if (!Recognizer) {
      events.onError("unavailable")
      return
    }
    let recognition: Recognition
    try {
      recognition = active = new Recognizer()
    } catch (error) {
      events.onError(startError(error))
      return
    }
    let quickEnds = 0
    let startedAt = performance.now()
    recognition.lang = language
    recognition.continuous = true
    recognition.interimResults = true
    recognition.onstart = () => { if (active === recognition) events.onListening() }
    recognition.onresult = ({ resultIndex, results }) => {
      if (active !== recognition) return
      quickEnds = 0
      let partial = ""
      for (let index = resultIndex; index < results.length; index += 1) {
        const text = results[index]?.[0]?.transcript ?? ""
        if (results[index]?.isFinal) events.onFinal(text)
        else partial += text
      }
      if (partial) events.onPartial(partial)
    }
    recognition.onerror = ({ error }) => {
      const code = errorCodes[error]
      if (active !== recognition || !code) return
      stop()
      events.onError(code)
    }
    // Browsers end a session after a silence, so start the next one until the call stops listening.
    recognition.onend = () => {
      if (active !== recognition) return
      quickEnds = performance.now() - startedAt < QUICK_END_MS ? quickEnds + 1 : 0
      if (quickEnds >= MAX_QUICK_ENDS) {
        stop()
        events.onError("unavailable")
        return
      }
      startedAt = performance.now()
      try { recognition.start() } catch (error) { stop(); events.onError(startError(error)) }
    }
    try { recognition.start() } catch (error) { stop(); events.onError(startError(error)) }
  }

  function hush() {
    window.speechSynthesis?.cancel()
    finishSpeaking?.()
  }

  return {
    listen,
    pause: stop,
    speak: (text, language) => new Promise((resolve) => {
      const synthesis = window.speechSynthesis
      if (!synthesis) return resolve()
      const utterance = new SpeechSynthesisUtterance(text)
      utterance.lang = language
      const done = () => { if (finishSpeaking === done) finishSpeaking = null; resolve() }
      finishSpeaking = done
      utterance.onend = utterance.onerror = done
      synthesis.speak(utterance)
    }),
    hush,
    end: () => { stop(); hush() },
  }
}
