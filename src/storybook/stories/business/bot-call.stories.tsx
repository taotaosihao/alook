import type { Meta, StoryObj } from "@storybook/nextjs-vite"
import { useState } from "react"
import { BotCallDialog } from "@/components/community/calls/bot-call-dialog"
import type { DM } from "@/lib/community/models/people"

const dm: DM = { id: "dm_call", userId: "bot_call", name: "Coder", discriminator: "0042", avatar: "C", avatarVersion: 0, status: "online", preview: "", peerKind: "bot" }

type Reply = { id: string; authorId: string; content: string; seq: number }

function Call({ mode }: { mode: "voice" | "video" }) {
  const [messages, setMessages] = useState<Reply[]>([])
  const [small, setSmall] = useState(false)
  return (
    <BotCallDialog
      dm={dm}
      mode={mode}
      startSeq={0}
      messages={messages}
      small={small}
      onSmall={setSmall}
      onEnd={() => {}}
      onSend={(_bot, content, attachments) => {
        const size = attachments ? ` (picture ${attachments[0]?.width}×${attachments[0]?.height})` : ""
        // The bot takes its time, so an instant answer comes first.
        setTimeout(() => setMessages((current) => [...current, { id: `reply-${current.length}`, authorId: dm.userId, content: `Oh, and I also heard: ${content.split("\n")[0]}${size}`, seq: current.length + 1 }]), 1_500)
        return Promise.resolve({ id: `sent-${messages.length}`, seq: messages.length })
      }}
    />
  )
}

const meta: Meta<typeof Call> = { title: "Web/Business/Bot Call", component: Call }
export default meta
type Story = StoryObj<typeof Call>

export const Voice: Story = { args: { mode: "voice" } }
export const VideoCall: Story = { args: { mode: "video" } }
