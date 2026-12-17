// Date helpers for <input type="date"> and <input type="datetime-local">.
// Those inputs work in the user's LOCAL time, but Date.toISOString() is UTC. In India that
// is 5½ hours behind, so using toISOString() there shows yesterday's date before 5:30 am
// and shifts saved times by 5½ hours. Always go through these helpers instead.

const pad = (value: number) => String(value).padStart(2, "0");

/** Today (or the given date) as YYYY-MM-DD in local time. */
export function localDateInput(date: Date = new Date()) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** A timestamp (ISO string or Date) as YYYY-MM-DDTHH:mm in local time, for datetime-local inputs. */
export function localDateTimeInput(value: string | Date = new Date()) {
  const date = typeof value === "string" ? new Date(value) : value;
  return `${localDateInput(date)}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Local date N days from today as YYYY-MM-DD. */
export function localDateInDays(days: number) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return localDateInput(date);
}
