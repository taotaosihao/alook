const smallSounds = /^(?:嗯|哦|噢|喔|啊|呃|额|唔|哎|对|是|好|行|的|呀|吧|uhhuh|mmhmm|mhm|mm|hm|hmm|uh|um|oh|ah|yeah|yep|yes|ok|okay|right)+$/

export function plain(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "")
}

/** Sounds a listener makes without wanting to take over. */
export function isSmallSound(text: string): boolean {
  const said = plain(text)
  return said.length <= 8 && smallSounds.test(said)
}
