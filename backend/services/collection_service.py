import asyncio
import inspect
import time
import uuid


class CollectionConflictError(RuntimeError):
    pass


class DeviceUnavailableError(RuntimeError):
    pass


class CollectionService:
    def __init__(self, collectors, reports, emit=None):
        self.collectors = collectors
        self.reports = reports
        self.emit = emit
        self._lock = asyncio.Lock()
        self._state = 'idle'
        self._session = None

    async def _emit(self, name, payload):
        if not self.emit:
            return
        result = self.emit(name, payload)
        if inspect.isawaitable(result):
            await result

    def get_status(self):
        if not self._session:
            return {
                'state': self._state,
                'isCollecting': False,
                'sessionId': None,
                'platform': None,
                'packageName': '',
                'deviceId': '',
                'intervalMs': 1000,
                'record': False,
                'startTime': None,
                'durationMs': 0,
            }
        return {
            'state': self._state,
            'isCollecting': self._state == 'collecting',
            **self._session,
        }

    async def start(self, package_name, platform, device_id, interval_ms, duration_ms, record):
        async with self._lock:
            if self._state == 'idle':
                self._state = 'starting'
                updating = False
            elif self._state == 'collecting' and self._session and self._session.get('platform') == platform:
                # 已有同平台采集在运行：直接切换记录状态/间隔/时长，无需停止重启
                updating = True
            else:
                raise CollectionConflictError('Collection task already running, please stop first')
            session = self._session

        collector = self.collectors[platform]
        session_id = session['sessionId'] if updating else uuid.uuid4().hex[:8]
        session_created = False
        try:
            if device_id:
                collector.set_device(device_id)

            if updating:
                device_info = session.get('deviceInfo') or await collector.get_device_info() or {}
                if record and self.reports.get_session(session_id) is None:
                    self.reports.create_session(session_id, {
                        'packageName': session.get('packageName', '') or package_name or '',
                        'platform': platform,
                        'deviceModel': device_info.get('model', 'Unknown'),
                        'deviceBrand': device_info.get('brand', ''),
                        'androidVersion': device_info.get('androidVersion', ''),
                        'iosVersion': device_info.get('iosVersion', ''),
                    })
                    if hasattr(self.reports, 'set_active_session'):
                        self.reports.set_active_session(session_id)
                    session_created = True
                async with self._lock:
                    self._session['record'] = record
                    self._session['intervalMs'] = interval_ms
                    self._session['durationMs'] = duration_ms
                collector.interval_ms = interval_ms
                await collector.set_duration(duration_ms)
                return {'deviceInfo': device_info, 'status': 'updated', **self.get_status()}

            device_info = await collector.get_device_info()
            if device_info is None:
                raise DeviceUnavailableError('无法连接目标设备，请确认设备在线并已正确选择')
            if record:
                self.reports.create_session(session_id, {
                    'packageName': package_name or '',
                    'platform': platform,
                    'deviceModel': device_info.get('model', 'Unknown') if device_info else 'Unknown',
                    'deviceBrand': device_info.get('brand', '') if device_info else '',
                    'androidVersion': device_info.get('androidVersion', '') if device_info else '',
                    'iosVersion': device_info.get('iosVersion', '') if device_info else '',
                })
                if hasattr(self.reports, 'set_active_session'):
                    self.reports.set_active_session(session_id)
                session_created = True

            async def data_callback(data):
                if self._session and self._session.get('sessionId') == session_id and self._session.get('record'):
                    self.reports.add_data(session_id, data)
                await self._emit('performance-data', {
                    'sessionId': session_id,
                    'platform': platform,
                    'data': data,
                })

            async def stopped_callback(reason):
                await self._finish(session_id, reason)

            started = await collector.start_collecting(
                package_name,
                data_callback,
                interval_ms,
                duration_ms,
                on_stopped=stopped_callback,
            )
            if not started:
                raise CollectionConflictError('Collection task already running, please stop first')

            async with self._lock:
                self._session = {
                    'sessionId': session_id,
                    'platform': platform,
                    'packageName': package_name,
                    'deviceId': collector.device_id,
                    'intervalMs': interval_ms,
                    'record': record,
                    'startTime': int(time.time() * 1000),
                    'durationMs': duration_ms,
                    'deviceInfo': device_info,
                }
                self._state = 'collecting'
            return {'deviceInfo': device_info, 'status': 'started', **self.get_status()}
        except Exception:
            if session_created:
                try:
                    self.reports.delete_session(session_id)
                except Exception:
                    pass
            if not updating:
                async with self._lock:
                    self._state = 'idle'
                    self._session = None
            raise

    async def _finish(self, session_id, reason):
        async with self._lock:
            if not self._session or self._session['sessionId'] != session_id:
                return
            self._state = 'idle'
            self._session = None
        if hasattr(self.reports, 'set_active_session'):
            self.reports.set_active_session(None)
        await self._emit('collection-stopped', {'sessionId': session_id, 'reason': reason})

    async def stop(self, reason='manual'):
        async with self._lock:
            if self._state == 'idle' or not self._session:
                return self.get_status()
            if self._state == 'stopping':
                return self.get_status()
            self._state = 'stopping'
            collector = self.collectors[self._session['platform']]
        await collector.stop_collecting(reason)
        return self.get_status()
