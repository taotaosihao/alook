import { expect, it } from "vitest"
import { acceptedOffer, asksWhich, directOrder, mayMean, maySameTopic, namesSomebody, pointsBack, saysWhat, withoutCall } from "./call-order"

const bots = [{ id: "main", name: "Fern" }, { id: "lin", name: "小林" }, { id: "lin2", name: "小林二号" }, { id: "keeper", name: "阿土", keeper: true as const }]
const to = (words: string) => directOrder(words, bots)?.id ?? null

it("passes on at once what is asked in so many words", () => {
  for (const words of ["帮我查一下现在演的是什么节目。", "上网搜一下明天上海的天气", "查查这个牌子的耳机多少钱", "你去搜一下最近的高铁票", "帮我查清楚这家餐厅几点关门", "网上找一下这首歌是谁唱的", "搜搜附近的修车店", "把会议标题改成周五评审", "帮我写一封请假邮件", "帮我建一个新的待办，明天交报告", "把刚才那个文件删掉", "Please look it up", "Can you search for that show", "Please send the file to Ann"]) expect([words, to(words)]).toEqual([words, "main"])
})

it("hears which bot is meant", () => {
  expect(to("让小林看看这个报错")).toBe("lin")
  expect(to("小林，你帮我把这张图发出去。")).toBe("lin")
  expect(to("叫小林二号查一下订单")).toBe("lin2")
  expect(to("问问阿土这周有什么安排")).toBe("keeper")
  expect(to("Ask fern to look at this")).toBe("main")
  expect(to("记住，我不吃香菜")).toBe("keeper")
  expect(directOrder("记住，我不吃香菜", bots.slice(0, 2))?.id).toBe("main")
})

it("leaves everything else to the mind", () => {
  for (const words of ["你好呀", "一加一等于几", "不用查了", "先别搜了", "查到了吗", "搜索功能怎么用", "我刚才查了一下，没什么问题", "你记住了吗", "小林昨天说了什么", "让小玲帮我查一下快递", "让小林和阿土都看看，叫阿土先说", "这个好看吗", "Did you look it up"]) expect([words, to(words)]).toEqual([words, null])
  // With only one bot there is nobody else it could be for.
  expect(directOrder("让小玲帮我查一下快递", bots.slice(0, 1))?.id).toBe("main")
  expect(directOrder("帮我查一下", [])).toBeNull()
  // With a search at hand, looking something up needs no bot, unless one is named or there is work to do as well.
  const searching = (words: string) => directOrder(words, bots, true)?.id ?? null
  for (const words of ["帮我查一下明天的天气", "上网搜一下谁赢了", "Can you check the weather?", "Look up who won"]) expect([to(words) !== null, searching(words)]).toEqual([true, null])
  for (const words of ["帮我查一下然后写个总结", "把标题改短一点", "记住，我不吃香菜"]) expect([words, searching(words)]).toEqual([words, to(words)])
})

it("knows when nobody was named at all", () => {
  for (const words of ["问问阿图这周有什么安排", "你叫小琳看看日志", "小玲，你帮我看看", "阿土那边能处理吗", "Ask Lynn to do it"]) expect([words, mayMean(words, bots[3]!)]).toEqual([words, true])
  for (const words of ["服务器现在是什么版本", "这个叫什么", "帮我叫个车", "告诉我几点了", "请问现在几点", "Tell me the time"]) expect([words, mayMean(words, bots[3]!)]).toEqual([words, false])
})

it("hears whether two requests can be about the same", () => {
  for (const [one, other] of [["再查一下天气", "查明天的天气"], ["帮我查一下那个", "查明天的天气"], ["查一下票价", "春晚门票价格和票价"], ["check the ticket price again", "look up the ticket price"]] as const) expect([one, maySameTopic(one, other)]).toEqual([one, true])
  for (const [one, other] of [["再查一下票价", "查明天的天气"], ["帮我查一下快递到哪了", "查画面里节目的名字"], ["check the train", "look up the ticket price"]] as const) expect([one, maySameTopic(one, other)]).toEqual([one, false])
})

it("knows an empty promise from one that says what it is about", () => {
  for (const text of ["稍等，我这就去查。", "好的，我这就去办。", "好的，我马上帮您处理。", "One moment, let me check that."]) expect([text, saysWhat(text)]).toEqual([text, false])
  for (const text of ["好的，我这就帮你搜附近的修车店。", "好的，我这就去查一下明天上海的天气。", "I’ll look up the ticket price."]) expect([text, saysWhat(text)]).toEqual([text, true])
})

it("knows when a bot has to hear what was said before", () => {
  const lin = bots.find(({ id }) => id === "lin")!
  for (const words of ["你让小林去改一下", "让小林看看这个报错", "小林，把刚才说的写进去", "让小林查一下它多少钱", "那个让小林去弄", "Ask 小林 to fix it"]) expect([words, pointsBack(words, lin)]).toEqual([words, true])
  for (const words of ["问问小林这周有什么安排", "那你让小林查一下明天上海的天气", "让小林看看昨天晚上的构建为什么失败", "Ask 小林 to check the build this week"]) expect([words, pointsBack(words, lin)]).toEqual([words, false])
})

it("does not take a notice for an order to tell somebody", () => {
  for (const words of ["你看一下这张通知，几号停电", "这张通知几点停电", "看通知上写的什么", "问问，几点开门"]) expect([words, namesSomebody(words)]).toEqual([words, false])
  for (const words of ["通知小林明天开会", "问问小琳", "把它交给阿土"]) expect([words, namesSomebody(words)]).toEqual([words, true])
})

it("understands a plain yes to another bot, and who shall be the one", () => {
  const taken = (words: string) => acceptedOffer(words, [bots[0]!, bots[3]!], "查订单物流位置")?.id ?? null
  for (const words of ["好，换阿土来办吧", "阿土", "那就阿土吧", "让阿土查一下订单", "交给阿土", "OK, let 阿土 do it"]) expect([words, taken(words)]).toEqual([words, "keeper"])
  for (const words of ["好", "行，换吧", "可以，换一个", "嗯", "Yes", "Fern 来吧", "yes, do it"]) expect([words, taken(words)]).toEqual([words, "main"])
  for (const words of ["不用", "不换阿土", "再等等", "算了", "别换", "No, wait", "一加一等于几", "让阿土看看明天的天气", "阿土昨天说了什么", "Fern 还是阿土都行", "它怎么还没好", "谁", ""]) expect([words, taken(words)]).toEqual([words, null])
})

it("takes the first bot out of a request that goes to another one", () => {
  for (const [words, rest] of [["叫小林查一下订单到哪了", "查一下订单到哪了"], ["小林，你帮我把这张图发出去", "把这张图发出去"], ["Ask 小林 to look it up", "look it up"], ["查一下小林的订单", "查一下小林的订单"], ["小林", "小林"]] as const) expect(withoutCall(words, { name: "小林" })).toBe(rest)
})

it("takes a bare yes to an offer only as the first answer, and a name also later", () => {
  const others = [{ id: "fern", name: "Fern", intro: "" }, { id: "keeper", name: "阿土", intro: "" }]
  for (const words of ["嗯", "好", "可以", "ok"]) {
    expect(acceptedOffer(words, others, "查一下订单")?.id).toBe("fern")
    expect(acceptedOffer(words, others, "查一下订单", true)).toBeNull()
  }
  expect(acceptedOffer("好，换阿土来办吧", others, "查一下订单", true)?.id).toBe("keeper")
})

it("tells the question which one shall do it from an answer to it", () => {
  const others = [{ id: "fern", name: "Fern", intro: "" }, { id: "keeper", name: "阿土", intro: "" }]
  for (const words of ["Fern还是阿土来查一下订单到哪了", "要让 fern 或者阿土来查吗", "Shall Fern or 阿土 look it up"]) expect(asksWhich(words, others)).toBe(true)
  for (const words of ["好，换阿土来办吧", "还是阿土吧", "Fern还是阿土都行", "随便，Fern或阿土", "不要 Fern，还是阿土吧", "either Fern or 阿土"]) expect(asksWhich(words, others)).toBe(false)
})
