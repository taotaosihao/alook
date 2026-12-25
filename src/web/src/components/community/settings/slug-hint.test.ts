import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, it, expect } from "vitest"
import { SlugHint } from "./slug-hint"

const render = (props: Parameters<typeof SlugHint>[0]) => renderToStaticMarkup(createElement(SlugHint, props))

describe("SlugHint", () => {
  it("renders nothing when neither invalid nor changed", () => {
    expect(render({ slug: "general", invalid: false, changed: false })).toBe("")
  })

  it("renders the invalid message when invalid", () => {
    expect(render({ slug: "", invalid: true, changed: false })).toContain("space, / or #")
  })

  it("renders 'Will be saved as <slug>' when changed", () => {
    const html = render({ slug: "My-Home", invalid: false, changed: true })
    expect(html.replace(/<[^>]+>/g, "")).toBe("Will be saved as My-Home")
    expect(html).toMatch(/<span[^>]*>My-Home<\/span>/)
  })

  it("invalid takes precedence over changed when both are set", () => {
    const html = render({ slug: "x", invalid: true, changed: true })
    expect(html).toContain("space, / or #")
    expect(html).not.toContain("Will be saved as")
  })
})
