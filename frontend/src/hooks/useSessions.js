import { useCallback, useEffect, useState } from 'react';
import { apiGet } from '../api';

export function useSessions({ includeData = false } = {}) {
  const [sessions, setSessions] = useState([]);
  const [selectedSession, setSelectedSession] = useState('');
  const [summary, setSummary] = useState(null);
  const [sessionData, setSessionData] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const loadSessions = useCallback(async () => {
    setError('');
    try {
      const data = await apiGet('/api/sessions');
      const nextSessions = Array.isArray(data) ? data : [];
      setSessions(nextSessions);
      setSelectedSession(current => {
        if (current && nextSessions.some(session => session.id === current)) return current;
        return nextSessions.at(-1)?.id || '';
      });
    } catch (requestError) {
      setSessions([]);
      setError(requestError.message || '加载会话失败');
    }
  }, []);

  useEffect(() => {
    loadSessions();
  }, [loadSessions]);

  useEffect(() => {
    if (!selectedSession) {
      setSummary(null);
      setSessionData([]);
      return;
    }

    let active = true;
    setLoading(true);
    setError('');
    const requests = [apiGet(`/api/sessions/${selectedSession}/summary`)];
    if (includeData) requests.push(apiGet(`/api/sessions/${selectedSession}/data`));

    Promise.all(requests)
      .then(([nextSummary, nextData = []]) => {
        if (!active) return;
        setSummary(nextSummary);
        setSessionData(Array.isArray(nextData) ? nextData : []);
      })
      .catch(requestError => {
        if (!active) return;
        setSummary(null);
        setSessionData([]);
        setError(requestError.message || '加载会话数据失败');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [includeData, selectedSession]);

  return {
    sessions,
    selectedSession,
    setSelectedSession,
    summary,
    sessionData,
    loading,
    error,
    refresh: loadSessions,
  };
}
