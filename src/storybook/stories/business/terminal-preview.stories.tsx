import { useState } from "react"
import type { Meta, StoryObj } from "@storybook/nextjs-vite"
import { expect, fn, userEvent, waitFor } from "storybook/test"
import { http } from "msw"
import { Fixtures } from "@/app/brand-visual/app-components"
import { Composer } from "@/components/community/messages/composer/composer"
import { ConversationFooterShell, ConversationFooterSlotProvider } from "@/components/community/messages/composer/conversation-footer-shell"
import { MessageList } from "@/components/community/messages/list/message-list"
import { TerminalPreview } from "@/components/community/terminal/terminal-preview"
import type { Msg } from "@/lib/community/models/message"
import { BusinessFixtures } from "../../preview/business-fixtures"
import { communityJson } from "../../preview/community-response"

const E = "\u001b"
const SCREEN = [
  `${E}[2m$ claude --resume${E}[0m`,
  "",
  `${E}[48;5;237m> fix the flaky upload test ${E}[0m`,
  "",
  `${E}[32m●${E}[0m ${E}[1mRead${E}[0m(src/upload/queue.test.ts)`,
  `  ⎿  Read ${E}[1m148${E}[0m lines`,
  "",
  `${E}[32m●${E}[0m ${E}[1mUpdate${E}[0m(src/upload/queue.ts)`,
  "  ⎿  Updated with 2 additions and 1 removal",
  `     ${E}[48;5;52m41 -   setTimeout(flush, 50)                                       ${E}[0m`,
  `     ${E}[48;5;22m41 +   await idle(queue)                                           ${E}[0m`,
  `     ${E}[48;5;22m42 +   flush()                                                     ${E}[0m`,
  "",
  `${E}[38;5;208m✻ Running the tests…${E}[0m ${E}[2m(38s · esc to interrupt)${E}[0m`,
  "",
  `${E}[38;5;240m${"─".repeat(120)}${E}[0m`,
  "❯ ",
  `${E}[38;5;240m${"─".repeat(120)}${E}[0m`,
  `  ${E}[38;5;211m⏵⏵ accept edits on${E}[0m ${E}[2m(shift+tab to cycle)${E}[0m`,
].join("\n")

const MESSAGES: Msg[] = [
  { id: "m-1", type: "chat", seq: 1, authorId: "demo-gus", authorName: "Gus", authorAvatar: "G", content: "Please fix the flaky upload test.", createdAt: "2026-12-28T08:00:00Z" },
  { id: "m-2", type: "chat", seq: 2, authorId: "demo-alli", authorName: "Alli", authorAvatar: "A", content: "On it. I will run the whole suite before I report back.", createdAt: "2026-12-28T08:01:00Z" },
]
const BOTS = [{ userId: "demo-alli", name: "Alli" }, { userId: "bot-builder", name: "Builder" }]

function Conversation({ bots = 1 }: { bots?: number }) {
  const [open, setOpen] = useState(true)
  const toggle = () => setOpen((current) => !current)
  return (
    <BusinessFixtures>
      <Fixtures accountId="demo-gus">
        <div className="mx-auto flex h-dvh w-full max-w-3xl flex-col overflow-hidden bg-background">
          <ConversationFooterSlotProvider reserveAccessorySlot>
            <div className="flex min-h-0 flex-1 flex-col">
              <MessageList channelId="story-terminal" channel="Alli" messages={MESSAGES} viewerUserId="demo-gus" historyStartKnown active onOpenThread={fn()} />
            </div>
            <ConversationFooterShell>
              {open && <TerminalPreview channelId="story-terminal" bots={BOTS.slice(0, bots)} onClose={toggle} />}
              <Composer channel="Alli" context="dm" members={[]} sendContract="accepted" autoFocus={false} onAcceptSend={() => true} onToggleTerminal={toggle} terminalOpen={open} />
            </ConversationFooterShell>
          </ConversationFooterSlotProvider>
        </div>
      </Fixtures>
    </BusinessFixtures>
  )
}

const answer = (body: { state: string; screen?: string }) => ({
  msw: { handlers: [http.post("*/api/community/bots/:id/terminal-preview", () => communityJson(body))] },
})

const meta: Meta<typeof Conversation> = { title: "Web/Business/Terminal Preview", component: Conversation, parameters: answer({ state: "live", screen: SCREEN }) }
export default meta
type Story = StoryObj<typeof Conversation>

export const Live: Story = {
  play: async ({ canvas }) => {
    await waitFor(() => expect(canvas.getByText(/Running the tests/)).toBeVisible())
    await userEvent.click(canvas.getByRole("button", { name: "Hide terminal", pressed: true }))
    await expect(canvas.queryByText(/Running the tests/)).toBeNull()
    await userEvent.click(canvas.getByRole("button", { name: "Show terminal" }))
    await waitFor(() => expect(canvas.getByText(/Running the tests/)).toBeVisible())
  },
}

export const SeveralBots: Story = { args: { bots: 2 } }

export const NothingRunning: Story = {
  parameters: answer({ state: "idle" }),
  play: async ({ canvas }) => {
    await waitFor(() => expect(canvas.getByRole("status")).toHaveTextContent("No terminal is running"))
  },
}
