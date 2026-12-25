import { File as NodeFile } from "node:buffer"
import { createHash, webcrypto } from "node:crypto"
import { COMMUNITY_CONTRACT_HEADER, COMMUNITY_CONTRACT_VERSION } from "@alook/shared/community-contract"
import { extractPageZipEntry, readPageZipEntries } from "@alook/shared/page-zip"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { saveFile } from "@/lib/file-save"
import { SESSION_ACCOUNT_HEADER } from "@/lib/session-account"
import { CommunityTestProvider } from "@/test/community-owner-fixture"
import { createCommunityQueryOwner } from "@/test/community-query-owner"
import { act, fireEvent, render, screen, setupUser, waitFor, within } from "@/test/react-dom-harness"
import { DeviceFiles } from "./device-files"

vi.mock("@/lib/file-save", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/file-save")>(),
  saveFile: vi.fn(),
}))

const fetchFiles = vi.fn<typeof fetch>()
const accountId = "files-owner"
const prefix = "/api/community/device-files"
const payload = "blueprint"

function sha256(bytes: string | Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex")
}

function json(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { [COMMUNITY_CONTRACT_HEADER]: String(COMMUNITY_CONTRACT_VERSION) } })
}

function fileEntry(name = "notes.txt", content = payload, targetMachineId = "web") {
  return { id: "df_notes", name, size: Buffer.byteLength(content), sha256: sha256(content), targetMachineId, expiresAtMs: Date.now() + 86_400_000 }
}

function download(body = payload, file = fileEntry()) {
  return new Response(body, {
    headers: { "X-Device-File-Size": String(file.size), "X-Content-SHA256": file.sha256 },
  })
}

function withOwner(owner: Awaited<ReturnType<typeof createCommunityQueryOwner>>) {
  return <CommunityTestProvider client={owner.client} registry={owner.registry}><DeviceFiles /></CommunityTestProvider>
}

function transferFile(name: string, contents: string, path = "") {
  const file = new File([contents], name)
  Object.defineProperty(file, "webkitRelativePath", { value: path })
  return file
}

async function chooseDestination(name: string) {
  const user = setupUser()
  await user.click(await screen.findByRole("combobox", { name: "Send to" }))
  await user.click(await screen.findByRole("option", { name }))
}

function routeRequests(files: () => unknown = () => []) {
  fetchFiles.mockImplementation((path) => {
    if (path === `${prefix}/targets`) {
      return Promise.resolve(json({ targets: [{ id: "web", name: "Web / Desktop" }, { id: "phone-1", name: "K70" }] }))
    }
    if (path === `${prefix}/sent`) return Promise.resolve(json({ files: [] }))
    if (path === `${prefix}/inbox`) return Promise.resolve(json({ files: files() }))
    return Promise.reject(new Error(`Unexpected request ${String(path)}`))
  })
  return fetchFiles.getMockImplementation()!
}

/** Sends XMLHttpRequest uploads through the same mocked fetch as every other request. */
class FetchBackedXhr {
  static hold: Promise<void> | null = null
  upload: { onprogress?: (event: { loaded: number }) => void } = {}
  status = 0
  responseText = ""
  timeout = 0
  onload?: () => void
  onerror?: () => void
  onabort?: () => void
  ontimeout?: () => void
  private aborted = false
  private url = ""
  private method = ""
  private readonly headers = new Headers()
  private response?: Response
  open(method: string, url: string) { this.method = method; this.url = url }
  setRequestHeader(name: string, value: string) { this.headers.set(name, value) }
  getResponseHeader(name: string) { return this.response?.headers.get(name) ?? null }
  abort() { this.aborted = true; this.onabort?.() }
  send(body: ArrayBuffer) {
    void (async () => {
      this.upload.onprogress?.({ loaded: Math.floor(body.byteLength / 2) })
      await FetchBackedXhr.hold
      if (this.aborted) return
      this.response = await fetch(this.url, { method: this.method, headers: this.headers, body })
      this.status = this.response.status
      this.responseText = await this.response.text()
      this.onload?.()
    })().catch(() => this.onerror?.())
  }
}

beforeEach(() => {
  FetchBackedXhr.hold = null
  vi.stubGlobal("XMLHttpRequest", FetchBackedXhr)
  vi.stubGlobal("fetch", fetchFiles)
  vi.stubGlobal("crypto", webcrypto)
  vi.stubGlobal("File", NodeFile)
  fetchFiles.mockReset()
  vi.mocked(saveFile).mockReset().mockResolvedValue({ status: "started" })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe("Device files", () => {
  it("uploads the selected file with its digest to the chosen Web / Desktop inbox and refreshes it", async () => {
    const file = fileEntry("café.txt")
    const incoming: (typeof file)[] = []
    const handle = routeRequests(() => incoming)
    fetchFiles.mockImplementation(async (path, init) => {
      if (init?.method !== "POST") return handle(path, init)
      const url = new URL(String(path), "https://alook.test")
      expect(url.pathname).toBe(`${prefix}/send`)
      expect(Object.fromEntries(url.searchParams)).toEqual({ target: "web", name: file.name, sha256: file.sha256 })
      const headers = new Headers(init.headers)
      expect(headers.get("Content-Type")).toBe("application/octet-stream")
      expect(headers.get(SESSION_ACCOUNT_HEADER)).toBe(accountId)
      expect(headers.get(COMMUNITY_CONTRACT_HEADER)).toBe(String(COMMUNITY_CONTRACT_VERSION))
      expect(Buffer.from(init.body as ArrayBuffer).toString()).toBe(payload)
      incoming.push(file)
      return json({ file }, 201)
    })
    render(withOwner(await createCommunityQueryOwner(accountId)))

    const picker = screen.getByTestId("device-files-source")
    const openPicker = vi.spyOn(picker, "click")
    fireEvent.click(screen.getByRole("button", { name: "Choose files" }))
    expect(openPicker).toHaveBeenCalledOnce()
    fireEvent.change(picker, { target: { files: [transferFile(file.name, payload)] } })
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled()
    await chooseDestination("Web / Desktop")
    fireEvent.click(screen.getByRole("button", { name: "Send" }))

    expect(await screen.findByText(`Sent ${file.name} to Web / Desktop`)).toBeVisible()
    expect(await screen.findByRole("button", { name: `Download ${file.name}` })).toBeEnabled()
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled()
    expect(fetchFiles.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1)
  })

  it("sends a folder ZIP with nested Unicode paths and exact file contents to a paired phone", async () => {
    const original = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "webkitdirectory")
    Object.defineProperty(HTMLInputElement.prototype, "webkitdirectory", { configurable: true, writable: true, value: false })
    try {
      const handle = routeRequests()
      fetchFiles.mockImplementation(async (path, init) => {
        if (init?.method !== "POST") return handle(path, init)
        const url = new URL(String(path), "https://alook.test")
        const bytes = new Uint8Array(init.body as ArrayBuffer)
        const hash = sha256(bytes)
        expect(Object.fromEntries(url.searchParams)).toEqual({ target: "phone-1", name: "project.zip", sha256: hash })
        const zip = readPageZipEntries(bytes)
        expect(zip.top).toBe("project")
        expect(zip.files.map((entry) => [entry.path, extractPageZipEntry(bytes, entry).toString()])).toEqual([
          ["readme.txt", "overview"],
          ["docs/空.txt", ""],
        ])
        return json({ file: { ...fileEntry("project.zip", "", "phone-1"), size: bytes.byteLength, sha256: hash } }, 201)
      })
      render(withOwner(await createCommunityQueryOwner(accountId)))
      const picker = screen.getByTestId("device-files-folder")
      const openPicker = vi.spyOn(picker, "click")
      fireEvent.click(screen.getByRole("button", { name: "Choose folder" }))
      expect(openPicker).toHaveBeenCalledOnce()
      fireEvent.change(picker, { target: { files: [
        transferFile("readme.txt", "overview", "project/readme.txt"),
        transferFile("空.txt", "", "project/docs/空.txt"),
      ] } })
      await chooseDestination("K70")
      fireEvent.click(screen.getByRole("button", { name: "Send" }))
      expect(await screen.findByText("Sent project.zip to K70")).toBeVisible()
      expect(screen.getByText("No files yet")).toBeVisible()
    } finally {
      if (original) Object.defineProperty(HTMLInputElement.prototype, "webkitdirectory", original)
      else Reflect.deleteProperty(HTMLInputElement.prototype, "webkitdirectory")
    }
  })

  it("refreshes the inbox and hands only verified bytes to the Save action", async () => {
    const file = fileEntry()
    const incoming: (typeof file)[] = []
    const handle = routeRequests(() => incoming)
    fetchFiles.mockImplementation(async (path, init) => {
      if (path !== `${prefix}/${file.id}/download`) return handle(path, init)
      expect(init).toMatchObject({ credentials: "same-origin", cache: "no-store", redirect: "error" })
      const headers = new Headers(init?.headers)
      expect(headers.get(SESSION_ACCOUNT_HEADER)).toBe(accountId)
      expect(headers.get(COMMUNITY_CONTRACT_HEADER)).toBe(String(COMMUNITY_CONTRACT_VERSION))
      return download("wrongtext", file)
    })
    render(withOwner(await createCommunityQueryOwner(accountId)))
    expect(await screen.findByText("No files yet")).toBeVisible()
    incoming.push(file)
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }))

    const button = await screen.findByRole("button", { name: `Download ${file.name}` })
    fireEvent.click(button)
    expect(await screen.findByRole("alert")).toHaveTextContent("File verification failed.")
    expect(saveFile).not.toHaveBeenCalled()

    fetchFiles.mockResolvedValueOnce(download("oversized payload", file))
    fireEvent.click(button)
    expect(await screen.findByRole("alert")).toHaveTextContent("File verification failed.")
    expect(saveFile).not.toHaveBeenCalled()

    fetchFiles.mockResolvedValueOnce(download(payload, file))
    fireEvent.click(button)
    expect(await screen.findByText("Download started")).toBeVisible()
    expect(saveFile).toHaveBeenCalledOnce()
    const [blob, name] = vi.mocked(saveFile).mock.calls[0]!
    expect(name).toBe(file.name)
    expect(await blob.text()).toBe(payload)
  })

  it("cancels a download and clears the inbox when the active account changes", async () => {
    const file = fileEntry()
    let resolveDownload!: (response: Response) => void
    const pending = new Promise<Response>((resolve) => { resolveDownload = resolve })
    const handle = routeRequests(() => [file])
    fetchFiles.mockImplementation((path, init) => {
      if (path === `${prefix}/${file.id}/download`) return pending
      if (path === `${prefix}/inbox` && new Headers(init?.headers).get(SESSION_ACCOUNT_HEADER) === "other-owner") {
        return Promise.resolve(json({ files: [] }))
      }
      return handle(path, init)
    })
    const owner = await createCommunityQueryOwner(accountId)
    const other = await createCommunityQueryOwner("other-owner")
    const view = render(withOwner(owner))
    fireEvent.click(await screen.findByRole("button", { name: `Download ${file.name}` }))
    await waitFor(() => expect(fetchFiles.mock.calls.some(([path]) => path === `${prefix}/${file.id}/download`)).toBe(true))
    const request = fetchFiles.mock.calls.find(([path]) => path === `${prefix}/${file.id}/download`)?.[1]

    view.rerender(withOwner(other))
    expect(request?.signal?.aborted).toBe(true)
    await act(async () => resolveDownload(download(payload, file)))
    expect(await screen.findByText("No files yet")).toBeVisible()
    expect(screen.queryByRole("button", { name: `Download ${file.name}` })).toBeNull()
    expect(saveFile).not.toHaveBeenCalled()
  })

  it("sends several dropped files one by one and keeps only the failed one for another try", async () => {
    const handle = routeRequests()
    let reject = true
    fetchFiles.mockImplementation(async (path, init) => {
      if (init?.method !== "POST") return handle(path, init)
      const name = new URL(String(path), "https://alook.test").searchParams.get("name")!
      if (name === "b.txt" && reject) return json({ error: "storage" }, 500)
      return json({ file: fileEntry(name, name, "phone-1") }, 201)
    })
    render(withOwner(await createCommunityQueryOwner(accountId)))
    await chooseDestination("K70")
    const files = ["a.txt", "b.txt", "c.txt"].map((name) => transferFile(name, name))
    fireEvent.drop(screen.getByTestId("device-files-drop"), { dataTransfer: { types: ["Files"], items: [], files } })
    fireEvent.click(await screen.findByRole("button", { name: "Send 3 files" }))
    expect(await screen.findByText("Sent 2. The rest are still in the list.")).toBeVisible()
    const queue = within(screen.getByTestId("device-files-queue"))
    expect(queue.getAllByRole("listitem")).toHaveLength(1)
    expect(queue.getByText("b.txt")).toBeVisible()
    expect(queue.getByRole("alert")).toHaveTextContent("Couldn’t confirm it was sent.")
    reject = false
    fireEvent.click(screen.getByRole("button", { name: "Send" }))
    expect(await screen.findByText("Sent b.txt to K70")).toBeVisible()
    expect(screen.queryByTestId("device-files-queue")).toBeNull()
  })

  it("refuses a dropped folder with a way forward", async () => {
    routeRequests()
    render(withOwner(await createCommunityQueryOwner(accountId)))
    fireEvent.drop(await screen.findByTestId("device-files-drop"), { dataTransfer: {
      types: ["Files"], items: [{ webkitGetAsEntry: () => ({ isDirectory: true }) }], files: [transferFile("photos", "")],
    } })
    expect(await screen.findByRole("alert")).toHaveTextContent("use Choose folder")
    expect(screen.queryByTestId("device-files-queue")).toBeNull()
  })

  it("deletes a received file only after confirmation", async () => {
    const file = fileEntry()
    let incoming = [file]
    const handle = routeRequests(() => incoming)
    fetchFiles.mockImplementation(async (path, init) => {
      if (init?.method !== "DELETE") return handle(path, init)
      expect(path).toBe(`${prefix}/${file.id}`)
      incoming = []
      return json({ ok: true })
    })
    render(withOwner(await createCommunityQueryOwner(accountId)))
    fireEvent.click(await screen.findByRole("button", { name: `Delete ${file.name}` }))
    const dialog = within(await screen.findByRole("alertdialog"))
    expect(fetchFiles.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false)
    fireEvent.click(dialog.getByRole("button", { name: "Delete file" }))
    expect(await screen.findByText("No files yet")).toBeVisible()
  })

  it("shows upload progress and keeps the file ready when sending is stopped", async () => {
    let release!: () => void
    FetchBackedXhr.hold = new Promise((resolve) => { release = resolve })
    routeRequests()
    render(withOwner(await createCommunityQueryOwner(accountId)))
    await chooseDestination("K70")
    fireEvent.change(screen.getByTestId("device-files-source"), { target: { files: [transferFile("big.bin", "12345678")] } })
    fireEvent.click(screen.getByRole("button", { name: "Send" }))
    expect(await screen.findByText(/Sending 50%/)).toBeVisible()
    fireEvent.click(screen.getByRole("button", { name: "Stop sending" }))
    expect(await screen.findByText("Stopped. Unsent files are still in the list.")).toBeVisible()
    release()
    expect(within(screen.getByTestId("device-files-queue")).getByText("big.bin")).toBeVisible()
    expect(screen.getByRole("button", { name: "Send" })).toBeEnabled()
    expect(fetchFiles.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false)
  })

  it("finishes sending when channel access changes during the upload", async () => {
    const file = fileEntry()
    const handle = routeRequests()
    fetchFiles.mockImplementation((path, init) => init?.method === "POST" ? Promise.resolve(json({ file }, 201)) : handle(path, init))
    let release!: () => void
    FetchBackedXhr.hold = new Promise((resolve) => { release = resolve })
    const owner = await createCommunityQueryOwner(accountId)
    render(withOwner(owner))
    await chooseDestination("Web / Desktop")
    fireEvent.change(screen.getByTestId("device-files-source"), { target: { files: [transferFile(file.name, payload)] } })
    fireEvent.click(await screen.findByRole("button", { name: "Send" }))
    await screen.findByText(/Sending 44%/)
    act(() => { owner.registry.runtime.ws.setState((state) => ({ ...state, accessEpoch: state.accessEpoch + 1 })) })
    release()
    expect(await screen.findByText(/^Sent notes\.txt/)).toBeVisible()
    expect(screen.queryByRole("button", { name: "Stop sending" })).toBeNull()
  })

  it("lists sent files with their state and takes one back after confirmation", async () => {
    let sent = [{ ...fileEntry("plan.pdf", payload, "phone-1"), sourceMachineId: "web", downloadedAtMs: null }]
    const handle = routeRequests()
    fetchFiles.mockImplementation(async (path, init) => {
      if (path === `${prefix}/sent`) return json({ files: sent })
      if (init?.method !== "DELETE") return handle(path, init)
      sent = []
      return json({ ok: true })
    })
    render(withOwner(await createCommunityQueryOwner(accountId)))
    const list = within(await screen.findByTestId("device-files-sent"))
    expect(await list.findByText("To K70")).toBeVisible()
    expect(list.getByText("Not downloaded yet")).toBeVisible()
    fireEvent.click(list.getByRole("button", { name: "Take back plan.pdf" }))
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Take back file" }))
    await waitFor(() => expect(screen.queryByTestId("device-files-sent")).toBeNull())
  })
})
