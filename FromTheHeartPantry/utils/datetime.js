const EASTERN_TIMEZONE = 'America/New_York';

const datePartsFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: EASTERN_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit'
});

const dateTimeFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: EASTERN_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: 'numeric',
  minute: '2-digit',
  second: '2-digit',
  timeZoneName: 'short'
});

const timeFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: EASTERN_TIMEZONE,
  hour: 'numeric',
  minute: '2-digit',
  timeZoneName: 'short'
});

function getEasternDateParts(date = new Date()) {
  const parts = datePartsFormatter.formatToParts(date);
  const year = Number(parts.find(p => p.type === 'year')?.value);
  const month = Number(parts.find(p => p.type === 'month')?.value);
  const day = Number(parts.find(p => p.type === 'day')?.value);
  return { year, month, day };
}

function getEasternDateString(date = new Date()) {
  const { year, month, day } = getEasternDateParts(date);
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function formatEasternDateTime(date = new Date()) {
  return dateTimeFormatter.format(date);
}

function formatEasternTime(date = new Date()) {
  return timeFormatter.format(date);
}

module.exports = {
  EASTERN_TIMEZONE,
  getEasternDateParts,
  getEasternDateString,
  formatEasternDateTime,
  formatEasternTime
};
