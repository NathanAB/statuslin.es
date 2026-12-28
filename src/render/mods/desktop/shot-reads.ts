import { SANDBOX_WORK_DIR } from '../mod-sandbox'
import type { AnalysisSandbox } from './desktop-sandbox'
import { type Layout, readLayout, readScrolled } from './framing'
import {
  type GreyRows,
  greyRowsCommand,
  parseGreyRows,
  parseProbes,
  parseRowProfile,
  probeCommand,
  rowProfileCommand,
} from './imagemagick'
import { expectOk } from './interact'
import type { RowProfile } from './rows'
import {
  type Column,
  PANE_BORDER,
  PROMPT_BORDER_COLUMNS,
  type Rect,
  SCROLLBAR_FOOT,
  WINDOW,
} from './screen'

export const SHOT = `${SANDBOX_WORK_DIR}/shot.png`
export const BASELINE = `${SANDBOX_WORK_DIR}/baseline.png`

async function greyRows(analysis: AnalysisSandbox, path: string, region: Rect): Promise<GreyRows> {
  const { stdout } = expectOk(
    await analysis.run(greyRowsCommand(path, region)),
    'reading the prompt box border',
  )
  return parseGreyRows(stdout, region)
}

export async function layoutOf(
  analysis: AnalysisSandbox,
  path: string,
): Promise<Layout & { scrolled: boolean }> {
  const regions = [PANE_BORDER, SCROLLBAR_FOOT]
  const command = probeCommand(path, regions, { capture: false })
  const { stdout } = expectOk(await analysis.run(command), 'reading the layout')
  const [pane, foot] = parseProbes(stdout, regions.length)
  if (!pane || !foot) throw new Error('missing layout probes')
  const prompt = await greyRows(analysis, path, PROMPT_BORDER_COLUMNS.prompt)
  const promptBesidePane = await greyRows(analysis, path, PROMPT_BORDER_COLUMNS.promptBesidePane)
  return { ...readLayout({ prompt, promptBesidePane, pane }), scrolled: readScrolled(foot) }
}

export async function rowProfile(
  analysis: AnalysisSandbox,
  columns: Column[],
  path = SHOT,
): Promise<RowProfile> {
  const { stdout } = expectOk(
    await analysis.run(rowProfileCommand(path, columns)),
    'reading the shot row by row',
  )
  return parseRowProfile(stdout, WINDOW.height)
}
