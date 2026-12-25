import { Fragment, type ReactNode } from "react"

/** Puts React nodes into the `{name}` slots of a translated sentence, so each language keeps its own word order. */
export function richMessage(template: string, nodes: Record<string, ReactNode>): ReactNode[] {
  return template.split(/(\{\w+\})/).map((part, index) => {
    const slot = /^\{(\w+)\}$/.exec(part)?.[1]
    const isSlot = slot !== undefined && Object.hasOwn(nodes, slot)
    return <Fragment key={index}>{isSlot ? nodes[slot] : part}</Fragment>
  })
}
