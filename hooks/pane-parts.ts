/**
 * 窓（ペイン）の mod が使い回す部品のうち、$ を使うもの（声を選ぶ画面 voice-pane.ts と、エンジンを入れる窓 setup-pane.ts の両方が使う）。
 * 判断だけの部品（回す印のコマ、状態の行、折り返しと幅、焦点の次の行、答えの読み方など）は voice-pane-logic.ts に置く。
 *
 *   startSpinnerTimer() 回す印のタイマー（$.clock.every で、印のコマを $.state に書き、読んでいる画面を描き直させる）
 *   paneWidthToSend()  窓の幅を中身に合わせる（変わったときだけ、同じ id で開き直して渡し直す。横に並べているときだけ）
 *   focusElement()     窓の中の key の要素に焦点を置く（置けたかを返す。例外を投げない）
 *   scrollToStart()    窓のスクロールする所の一番上を見せる（例外を投げない）
 *   appendNotices()    会話に知らせを 1 行ずつ出す（例外を投げない）
 *   runModScript()     scripts/ のスクリプトを mod の形（1 つ目の引数が mod）で起動して、標準出力を返す
 *
 * claude plugin validate は、$ を窓の mod の関数とここの関数に渡すことは受けるが、オブジェクトのメソッドに渡すことと、$.state の atom を
 * 引数で受け取って書くことは断る。そのため、ここは $ を受ける関数と、覚えを受け取って決めるだけの関数にし、atom を書く所と $.ui.open は、
 * 各窓の mod にそのまま書く
 */
import type { EngineInterface, Timer } from 'claude-code'

import { SPINNER_FRAMES, SPINNER_INTERVAL_MS } from './voice-pane-logic'

/**
 * 空の行に描く文字。文字のない Text では、空の行が描かれなかった（2026-12-11 の手での確かめ。ライセンスの全文の見出しの前の空の行）ので、
 * 幅 1 の見えない文字を描く。ふつうの空白でなくノーブレークスペースにするのは、文字を詰める画面（Desktop など）でも、行を残すため
 */
export const BLANK_LINE = '\u00a0'

/**
 * 回す印のタイマー（回していないときは timer が null）。印のコマを書く atom は、claude plugin validate が読めるよう、書く所（各窓の mod）に
 * そのまま書くので、ここはタイマーの出し入れだけを持つ
 */
export type SpinnerTimer = { timer: Timer | null }

/** 印を回し始める（もう回していれば何もしない）。advance は、SPINNER_INTERVAL_MS ごとに印のコマを 1 つ進める（nextSpinnerTick()） */
export function startSpinnerTimer($: EngineInterface, spinner: SpinnerTimer, advance: () => void): void {
  if (spinner.timer !== null) return
  spinner.timer = $.clock.every(SPINNER_INTERVAL_MS, advance)
}

/** 印を止める（回していなければ何もしない。ホットリロードでは、Claude Code が止める） */
export function stopSpinnerTimer(spinner: SpinnerTimer): void {
  spinner.timer?.cancel()
  spinner.timer = null
}

/** 印の次のコマ */
export function nextSpinnerTick(tick: number): number {
  return (tick + 1) % SPINNER_FRAMES.length
}

/**
 * 窓の幅を中身に合わせるための覚え（paneWidthToSend()、paneRendered()）。開いている id を開くと、2 つ目の画面は作らず、columns などを
 * 決め直す（横に並べているときだけ。上に開いているときは columns を使わないので、横に並べたときに渡し直す）。Claude Code が、
 * ターミナルの幅の 45% までに収める。ターミナルの幅が変わったときも、同じ幅を渡し直して上限を当て直させる（上限は開くたびに決め直すと
 * 書かれているが、ターミナルの幅が変わったときに当て直すかは書かれていないため）
 *   opened    最後に開いたときに渡した幅
 *   docked    窓を横に並べているか（最後に描いたときの席）
 *   pending   上に開いている間に中身の幅が変わったか（横に並べたら、渡し直す）
 *   viewport  最後に描いたときのターミナルの幅（e.viewport.columns）
 */
export type PaneWidth = { opened: number | null; docked: boolean; pending: boolean; viewport: number | null }

export function newPaneWidth(): PaneWidth {
  return { opened: null, docked: false, pending: false, viewport: null }
}

/** 窓を新しく開く前に、前に描いたときの席とターミナルの幅を忘れる（開いている窓に焦点を移すだけのときは呼ばない） */
export function restartPaneWidth(width: PaneWidth): void {
  width.docked = false
  width.pending = false
  width.viewport = null
}

/**
 * 中身の幅（columns）を、同じ id で開き直して渡し直すか。渡すなら、その幅を覚えて true を返す（呼ぶ側が $.ui.open で渡す）。
 * 変わったときだけ渡す（force なら、変わっていなくても渡す。ターミナルの幅が変わったとき）。窓が閉じていれば渡さない（読んでいる間に
 * 閉じたときも開き直さないよう、開く直前に確かめる）。上に開いているときは渡さず、横に並べたときに渡し直す
 */
export function paneWidthToSend(width: PaneWidth, columns: number, isOpen: boolean, force: boolean): boolean {
  if (!isOpen || (!force && columns === width.opened)) return false
  if (!width.docked) {
    width.pending = true
    return false
  }
  width.opened = columns
  return true
}

/**
 * 描いたとき（ui.render）。席とターミナルの幅を覚え、渡し直すかを返す（描いている間は開けないので、呼ぶ側が、描き終えてから渡し直す）。
 * sync は、上に開いている間に中身の幅が変わっていた。force は、ターミナルの幅が変わった（変わっていなくても渡し直す）
 */
export function paneRendered(width: PaneWidth, placement: string, terminalColumns: number | null): { sync: boolean; force: boolean } {
  width.docked = placement === 'dock'
  const sync = width.docked && width.pending
  if (sync) width.pending = false
  const force = width.docked && width.viewport !== null && terminalColumns !== null && terminalColumns !== width.viewport
  width.viewport = terminalColumns
  return { sync, force }
}

/**
 * 窓（requestId）の中の key の要素に焦点を置き、置けたかを返す。まだ描かれていなければ、$.ui.focus が描かれるまで待つ。
 * 断られたときと、窓がもう閉じたときは false（焦点は前のまま）
 */
export async function focusElement($: EngineInterface, requestId: string, key: string): Promise<boolean> {
  try {
    const result = await $.ui.focus({ requestId, key })
    return result.deny === undefined
  } catch {
    return false
  }
}

/** 窓（id）のスクロールする所の一番上を見せる（$.ui.scroll のない版や、窓が閉じたときは何もしない） */
export async function scrollToStart($: EngineInterface, id: string): Promise<void> {
  try {
    await $.ui.scroll({ in: id, to: 'start' })
  } catch {
    // 一番上を見せられなくても、読むことはできる
  }
}

/**
 * 会話に、知らせを 1 行ずつ出す（kind は知らせの種類。saved は声を選ぶ画面の知らせ、setup はエンジンを入れる窓の知らせ）。足せない行が
 * あっても、次の行は足してみる。例外を投げない。
 * 知らせの名前は、$.session.append を呼ぶ所に文字のまま書く（本物の Claude Code は、読み込むときに読んだ呼び方だけを通し、名前を変数で
 * 渡すと、会話に足すのを断るため。claude plugin test で確かめた）
 */
export async function appendNotices($: EngineInterface, texts: readonly string[], kind: 'saved' | 'setup'): Promise<void> {
  for (const text of texts) {
    try {
      // 名前のない知らせは、ターミナルに描かれない（名前付きの行は、その 1 行目が薄い字で描かれる）
      if (kind === 'setup') await $.session.append({ message: { type: 'system', name: 'voice-reply.setup', content: [{ type: 'text', text }] } })
      else await $.session.append({ message: { type: 'system', name: 'voice-reply.saved', content: [{ type: 'text', text }] } })
    } catch {
      // 会話に足せなくても、したこと（声を決めた、エンジンを入れた）は変わらない
    }
  }
}

/**
 * プラグインの scripts/ にあるスクリプトを、mod の形（`node （スクリプト） mod （引数）`）で起動して、終わるのを待ち、標準出力を返す。
 * 起動できなかった、timeoutMs までに終わらなかったときは、例外を投げる（呼ぶ側が、わけを 1 行にする）
 */
export async function runModScript(
  $: EngineInterface,
  script: string,
  args: readonly string[],
  init: { stdin?: string; timeoutMs: number },
): Promise<string> {
  const env = await $.process.hookEnv()
  const { stdout } = await $.process.run(['node', `${env.CLAUDE_PLUGIN_ROOT}/scripts/${script}`, 'mod', ...args], { env, ...init })
  return stdout
}
