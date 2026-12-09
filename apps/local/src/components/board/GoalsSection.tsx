import type { BoardGoal } from '../../server/board'
import { EmptyState } from '../states'

const projects = (n: number) => (n === 1 ? '1 project' : `${n} projects`)

/**
 * Goals: the active goals, each with its momentum and its number of projects (U-2). A goal has no
 * time, so its margin is empty, and its momentum is a word, never a state (DESIGN.md, the state
 * vocabulary).
 */
export function GoalsSection({ goals }: { goals: BoardGoal[] }) {
  return (
    <section className="section" aria-labelledby="board-goals">
      <h2 id="board-goals" className="section__title">Goals</h2>
      {goals.length === 0 ? (
        <EmptyState title="No active goals" help="Goals you are working towards show here." />
      ) : (
        <ul className="section__list">
          {goals.map(goal => (
            <li key={goal.id} className="row">
              <div className="row__time" />
              <div>
                <div className="row__title">{goal.title}</div>
                <div className="row__meta">
                  <span>Momentum: {goal.momentum}</span>
                  <span>{projects(goal.projectCount)}</span>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
