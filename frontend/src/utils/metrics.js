const BATTERY_STATUS_MAP = {
  Charging: '充电中',
  Discharging: '放电中',
  'Not Charging': '未充电',
  Full: '已充满',
  Unknown: '未知',
};

export function formatBatteryStatus(status) {
  return BATTERY_STATUS_MAP[status] || status || '';
}

export function isMetricValid(data, metric) {
  return data?._meta?.metrics?.[metric]?.valid !== false;
}

export function getMetricValue(data, metric, selector) {
  if (!data || !isMetricValid(data, metric)) return null;
  const value = selector(data);
  return value === undefined || value === null ? null : value;
}

export function formatSessionLabel(session) {
  const date = new Date(session.startTime);
  return `${session.packageName} - ${date.toLocaleString('zh-CN')} (${session.dataPoints}点)`;
}
