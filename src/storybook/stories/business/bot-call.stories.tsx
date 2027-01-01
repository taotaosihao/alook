import type { Meta, StoryObj } from "@storybook/nextjs-vite"
import { useState } from "react"
import { fn } from "storybook/test"
import { BotCallDialog } from "@/components/community/calls/bot-call-dialog"
import { CallTranscript } from "@/components/community/calls/call-transcript"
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
      onOpenChat={fn()}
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

export const WhatWasSaid: Story = {
  args: { mode: "voice" },
  render: () => (
    <div className="flex h-96 w-96 flex-col rounded-xl bg-popover p-2 text-popover-foreground">
      <CallTranscript
        voice="Alook"
        hearing="And when is"
        onOpenChat={fn()}
        lines={[
          { key: 1, by: "caller", text: "Which show was that robot dance in?" },
          { key: 2, by: "voice", text: "One moment, I’ll have Lin look it up." },
          { key: 3, by: { id: "bot_lin", name: "Lin" }, text: "It is **Yang BOT**, directed by Zhang Yimou for the 2025 Spring Festival Gala. Unitree’s H1 robots danced with students of the Xinjiang Arts University.\n\n- Source: [CCTV](https://example.com)\n- Three more reports say the same\n- The clip is in the chat" },
          { key: 4, by: "voice", text: "Lin found it. It was Yang BOT, in the 2025 gala." },
        ]}
      />
    </div>
  ),
}
