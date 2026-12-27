import { FirstRunNotice } from '../components/FirstRunNotice'
import { GoalsSection } from '../components/board/GoalsSection'
import { TodaySection } from '../components/board/TodaySection'
import { UpcomingSection } from '../components/board/UpcomingSection'
import { loadBoard } from '../server/board'
import { ConfigFileError, geminiKey } from '../server/config-file'
import { formatInTimezone } from '../server/context'
import { getDb } from '../server/db'

// Read on every request, never prerendered: a build must not open a database.
export const dynamic = 'force-dynamic'

const DAY: Omit<Intl.DateTimeFormatOptions, 'timeZone'> = { weekday: 'long', month: 'long', day: 'numeric' }

/**
 * The Gemini key is missing; an Anthropic key doesn't count, as Claude runs on the Claude Code login.
 * A config file that can't be read counts as missing, so the board still shows.
 */
function keysMissing(): boolean {
  try {
    return !geminiKey()
  } catch (err) {
    if (err instanceof ConfigFileError) return true
    throw err
  }
}

/**
 * `/`: the overview board (U-2). Today, Coming up and Goals, from live queries, with Done and
 * Snooze on each row. While the Gemini key is missing, the first-run notice is at the top (B-2).
 */
export default async function Page() {
  const now = new Date()
  const board = loadBoard(await getDb(), now)

  return (
    <main className="mx-auto max-w-2xl p-6">
      {keysMissing() && <FirstRunNotice />}
      <header className="pagehead">
        <h1 className="pagehead__title">Overview</h1>
        <span className="pagehead__aside">{formatInTimezone(now.toISOString(), board.timezone, DAY)}</span>
      </header>
      <TodaySection today={board.today} />
      <UpcomingSection upcoming={board.upcoming} />
      <GoalsSection goals={board.goals} />
    </main>
  )
}
