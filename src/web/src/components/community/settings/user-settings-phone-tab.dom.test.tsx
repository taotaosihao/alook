import { beforeEach, describe, expect, it, vi } from "vitest"
import { fireEvent, render } from "@/test/react-dom-harness"
import { CommunityTestProvider } from "@/test/community-owner-fixture"
import { createCommunityQueryOwner } from "@/test/community-query-owner"
import { UserSettings } from "./user-settings"

const state = vi.hoisted(() => ({ phone: false, open: vi.fn() }))
vi.mock("@/lib/community/phone-tools", () => ({
  usePhoneTools: () => state.phone,
  openPhoneTool: state.open,
}))
vi.mock("@/hooks/use-mobile", () => ({ useBreakpoint: () => "desktop", useIsMobile: () => false }))
vi.mock("@/hooks/community/use-billing", () => ({ useBilling: () => ({}) }))
vi.mock("@/components/community/billing/billing-sheet", () => ({ BillingContent: () => null }))

describe("UserSettings Phone tab", () => {
  beforeEach(() => {
    state.phone = false
    state.open.mockReset()
  })

  async function renderSettings() {
    const owner = await createCommunityQueryOwner()
    return render(
      <CommunityTestProvider client={owner.client} registry={owner.registry}>
        <UserSettings
          billingEnabled={false}
          onClose={() => {}}
          userId="user-1"
          userName="Scott"
          userEmail="scott@example.com"
          aboutMe=""
          avatar="S"
          statusEmoji={null}
          statusText={null}
          onSave={() => {}}
          onAccountDeleted={async () => {}}
        />
      </CommunityTestProvider>,
    )
  }

  it("hides the Phone tab outside the Android app", async () => {
    const view = await renderSettings()
    expect(view.queryByRole("tab", { name: "Phone" })).toBeNull()
  })

  it("shows the Phone tab inside the Android app and opens native tools", async () => {
    state.phone = true
    const view = await renderSettings()
    const phoneTab = view.getByRole("tab", { name: "Phone" })
    fireEvent.click(phoneTab)
    expect(view.queryByRole("button", { name: /Phone settings/ })).toBeNull()
    fireEvent.click(view.getByRole("button", { name: /Device & permissions/ }))
    expect(state.open).toHaveBeenCalledExactlyOnceWith("permissions")
    state.open.mockClear()
    fireEvent.click(view.getByRole("button", { name: /Local Linux & Daemon/ }))
    expect(state.open).toHaveBeenCalledExactlyOnceWith("runtime")
  })
})
