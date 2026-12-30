/** The screen recordings of meetings, in short parts that each play by themselves. They never leave this device. */
export interface RecordedPart { owner: string; meetingId: string; startMs: number; video: Blob }
export const SCREEN_PART_MS = 15_000

const STORE = "parts"
let opening: Promise<IDBDatabase> | null = null

function database(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("alook-meeting-screens", 1)
    request.onupgradeneeded = () => { request.result.createObjectStore(STORE, { keyPath: ["meetingId", "startMs"] }).createIndex("owner", "owner") }
    request.onsuccess = () => { resolve(request.result) }
    request.onerror = () => { reject(request.error ?? new Error("no storage")) }
  }).catch((error: unknown) => { opening = null; throw error })
  return opening
}
async function run<T>(mode: IDBTransactionMode, ask: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const transaction = (await database()).transaction(STORE, mode)
  const request = ask(transaction.objectStore(STORE))
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => { resolve(request.result) }
    transaction.onabort = () => { reject(transaction.error ?? new Error("not saved")) }
  })
}
const partsOf = (meetingId: string) => IDBKeyRange.bound([meetingId, 0], [meetingId, Infinity])

let keeping: Promise<unknown> = Promise.resolve()
/** The video comes when the part is complete. */
export function keepPart(part: Omit<RecordedPart, "video">, video: Blob | Promise<Blob>): Promise<void> {
  const kept = Promise.resolve(video).then(async (complete) => { if (complete.size > 0) await run("readwrite", (store) => store.put({ ...part, video: complete })) })
  keeping = Promise.allSettled([keeping, kept])
  return kept
}
/** Where each part of a meeting starts, in order, once the last one is kept. */
export async function partStarts(meetingId: string): Promise<number[]> {
  if (typeof indexedDB === "undefined") return []
  await keeping
  return (await run("readonly", (store) => store.getAllKeys(partsOf(meetingId)))).map((key) => (key as [string, number])[1])
}
export const readPart = (meetingId: string, startMs: number): Promise<RecordedPart | undefined> => run("readonly", (store) => store.get([meetingId, startMs]) as IDBRequest<RecordedPart | undefined>)
export async function forgetScreen(meetingId: string): Promise<void> {
  if (typeof indexedDB !== "undefined") await run("readwrite", (store) => store.delete(partsOf(meetingId)))
}
/** The meetings of one account that have a recording here. */
export async function recordedMeetings(owner: string): Promise<string[]> {
  if (typeof indexedDB === "undefined") return []
  return [...new Set((await run("readonly", (store) => store.index("owner").getAllKeys(owner))).map((key) => (key as [string, number])[0]))]
}
/** The part in which a moment was recorded, if it was. */
export const screenPartAt = (starts: readonly number[], ms: number): number | undefined => starts.findLast((start) => start <= ms && ms < start + SCREEN_PART_MS)
