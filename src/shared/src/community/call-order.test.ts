import { expect, it } from "vitest"
import { directOrder, mayMean, maySameTopic, saysWhat } from "./call-order"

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
