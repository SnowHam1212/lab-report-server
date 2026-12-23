const TZ = 'Asia/Tokyo';
export const MINUTE = 60_000;

const time = new Intl.DateTimeFormat('ja-JP', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const day = new Intl.DateTimeFormat('sv-SE', { timeZone: TZ });

export const hhmm = (ms: number) => time.format(ms);
/** 日本時間の日付（YYYY-MM-DD） */
export const dayKey = (ms: number) => day.format(ms);
export const monthDay = (ms: number) => {
  const [, m, d] = dayKey(ms).split('-');
  return `${Number(m)}/${Number(d)}`;
};
