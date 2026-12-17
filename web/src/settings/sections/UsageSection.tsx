// OWNER: S14 settings-memory. This month's counted AI responses. Informational only: writing
// never stops, whatever the count.
import { useStore } from '../../lib/store';
import { AI_CALL_NAME } from '../../../../shared/brand';
import { SetRow, findItem } from '../controls';
import { settingsStore } from '../settingsStore';

const fmtDate = (ms: number) =>
  new Date(ms).toLocaleDateString(undefined, { month: 'long', day: 'numeric', timeZone: 'UTC' });

export function UsageSection() {
  const usage = useStore(settingsStore, (s) => s.data?.usage ?? null);
  if (!usage) return <p className="set-muted">Loading…</p>;
  const { used, limit, remaining } = usage;
  const pct = limit ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  return (
    <SetRow
      item={findItem('usage', 'usageCount')}
      stacked
      hint={`Only notes, replies and chat answers count. When ${AI_CALL_NAME} reads and stays quiet, nothing is counted.`}
    >
      {(ids) => (
        <div className="set-usage" data-testid="usage">
          <p className="set-usage-figure" aria-describedby={ids.hintId}>
            <strong data-testid="usage-used">{used}</strong>
            {limit !== null ? <> of <strong data-testid="usage-limit">{limit}</strong> responses used</> : <> responses so far</>}
          </p>
          {limit !== null && (
            <div
              className="set-meter"
              role="meter"
              aria-labelledby={ids.labelId}
              aria-valuemin={0}
              aria-valuemax={limit}
              aria-valuenow={used}
              aria-valuetext={`${used} of ${limit}`}
            >
              <span style={{ width: `${pct}%` }} />
            </div>
          )}
          <p className="set-muted">
            {limit === null
              ? 'This server sets no monthly limit.'
              : remaining === 0
                ? `You have reached this month's limit. Writing and saving carry on as usual; ${AI_CALL_NAME} picks up again next month.`
                : `${remaining} left this month.`}
            {' '}Counting since {fmtDate(usage.periodStart)}.
          </p>
        </div>
      )}
    </SetRow>
  );
}
