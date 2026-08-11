import { useEffect, useState } from 'react';

const DEFAULT_MAX_POINTS = 120;

function validValue(value, isValid = true) {
  return isValid && value !== undefined && value !== null ? value : null;
}

function toHistoryPoint(data, index) {
  const meta = data?._meta?.metrics || {};
  const networkLatency = data?.network?.latency;
  const networkValid = networkLatency !== undefined && networkLatency !== null && networkLatency >= 0;

  return {
    time: index,
    fps: validValue(data?.fps?.fps, meta.fps?.valid !== false),
    sysCpu: validValue(data?.cpu?.system, meta.cpu?.valid !== false),
    appCpu: validValue(data?.cpu?.app, meta.cpu?.valid !== false),
    gpu: validValue(data?.gpu?.usage, meta.gpu?.valid !== false),
    memory: validValue(data?.memory?.systemUsage, meta.memory?.valid !== false),
    temperature: validValue(data?.temperature?.battery, meta.temperature?.valid !== false),
    battery: validValue(data?.battery?.level, meta.battery?.valid !== false),
    network: validValue(networkLatency, networkValid && meta.network?.valid !== false),
    jankRate: validValue(data?.fps?.jankRate, meta.fps?.valid !== false),
    frameTime: validValue(data?.fps?.avgFrameTime, meta.fps?.valid !== false),
  };
}

export function useMetricHistory(currentData, maxPoints = DEFAULT_MAX_POINTS) {
  const [history, setHistory] = useState([]);

  useEffect(() => {
    if (!currentData) return;
    setHistory(previous => {
      const next = [...previous, toHistoryPoint(currentData, previous.length)];
      return next.length > maxPoints ? next.slice(-maxPoints) : next;
    });
  }, [currentData, maxPoints]);

  return history;
}
