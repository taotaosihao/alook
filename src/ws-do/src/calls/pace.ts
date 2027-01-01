const PIECE_MS = 1_000
/** The service takes a piece of sound a second, and after a pause three at once. One more ends the session. Half a piece is kept back, because its clock is not ours. */
const AT_ONCE = 3 - 0.5

/** When the next piece of sound may go. Pieces that got stuck on the way arrive together, so each one that is not confirmed counts as arriving only now. */
export class Pace {
  private left = AT_ONCE
  private countedAt = Date.now()
  private readonly onTheWay: { id: string; at: number }[] = []
  /** Before the first one the time of sending has to do. */
  private confirms = false

  private count(pieces: number, now: number) {
    this.left = Math.min(AT_ONCE, this.left + (now - this.countedAt) / PIECE_MS) - pieces
    this.countedAt = now
  }

  sent(id: string, now: number) {
    this.onTheWay.push({ id, at: now })
    if (!this.confirms) this.count(1, now)
  }

  confirmed(id: string | undefined, now: number) {
    const pieces = this.onTheWay.findIndex((piece) => piece.id === id) + 1
    if (pieces === 0) return
    if (!this.confirms) this.left = AT_ONCE
    this.confirms = true
    this.onTheWay.splice(0, pieces)
    this.count(pieces, now)
  }

  mayGo(now: number): boolean {
    this.count(0, now)
    return this.left - (this.confirms ? this.onTheWay.length : 0) >= 1
  }

  /** How long the oldest piece has been on its way. */
  stuckMs(now: number): number {
    return this.confirms && this.onTheWay[0] ? now - this.onTheWay[0].at : 0
  }
}
