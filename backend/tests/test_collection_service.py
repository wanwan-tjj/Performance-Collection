import asyncio

import pytest

from services.collection_service import CollectionConflictError, CollectionService, DeviceUnavailableError


class FakeCollector:
    def __init__(self, device_info=None, start_error=None, device_offline=False):
        self.device_id = ''
        self.device_info = device_info if device_info is not None else {'model': 'Test Device'}
        self.device_offline = device_offline
        self.start_error = start_error
        self.started = []
        self.stopped = []
        self.durations = []
        self.interval_ms = 1000
        self.on_stopped = None

    def set_device(self, device_id):
        self.device_id = device_id

    async def get_device_info(self):
        if self.device_offline:
            return None
        return self.device_info

    async def start_collecting(self, package_name, callback, interval_ms, duration_ms, on_stopped=None):
        if self.start_error:
            raise self.start_error
        self.started.append((package_name, interval_ms, duration_ms))
        self.interval_ms = interval_ms
        self.on_stopped = on_stopped
        return True

    async def stop_collecting(self, reason='manual'):
        self.stopped.append(reason)
        if self.on_stopped:
            callback = self.on_stopped
            self.on_stopped = None
            await callback(reason)

    async def set_duration(self, duration_ms):
        self.durations.append(duration_ms)


class FakeReports:
    def __init__(self):
        self.sessions = {}

    def create_session(self, session_id, info):
        self.sessions[session_id] = {'info': info, 'data': []}

    def delete_session(self, session_id):
        self.sessions.pop(session_id, None)

    def get_session(self, session_id):
        return self.sessions.get(session_id)

    def add_data(self, session_id, data):
        self.sessions[session_id]['data'].append(data)


@pytest.mark.asyncio
async def test_service_rejects_unreachable_device_and_rolls_back():
    reports = FakeReports()
    collector = FakeCollector(device_offline=True)
    service = CollectionService({'android': collector}, reports)

    with pytest.raises(DeviceUnavailableError, match='无法连接'):
        await service.start('com.example.game', 'android', 'device-dead', 1000, 0, True)

    assert service.get_status()['state'] == 'idle'
    assert reports.sessions == {}


@pytest.mark.asyncio
async def test_service_rejects_second_start_while_collecting():
    service = CollectionService({'android': FakeCollector(), 'ios': FakeCollector()}, FakeReports())
    await service.start('com.example.game', 'android', None, 1000, 0, True)

    with pytest.raises(CollectionConflictError):
        await service.start('com.example.other', 'ios', None, 1000, 0, True)


@pytest.mark.asyncio
async def test_service_toggles_record_on_running_session_without_restart():
    reports = FakeReports()
    collector = FakeCollector()
    service = CollectionService({'android': collector}, reports)

    first = await service.start('com.example.game', 'android', 'device-2', 1000, 0, False)
    session_id = first['sessionId']
    assert reports.sessions == {}
    assert first['record'] is False

    # 运行中直接开启记录（不改会话、不重启采集）
    updated = await service.start('com.example.game', 'android', 'device-2', 2000, 30000, True)
    assert updated['sessionId'] == session_id
    assert updated['record'] is True
    assert updated['durationMs'] == 30000
    assert collector.started == [('com.example.game', 1000, 0)]  # 未重新 start_collecting
    assert collector.durations == [30000]
    assert reports.sessions[session_id]['info']['packageName'] == 'com.example.game'

    # 再次关闭记录：会话保留，采集继续
    updated_off = await service.start('com.example.game', 'android', 'device-2', 2000, 0, False)
    assert updated_off['record'] is False
    assert updated_off['sessionId'] == session_id
    assert collector.started == [('com.example.game', 1000, 0)]
    assert collector.durations == [30000, 0]
    assert session_id in reports.sessions


@pytest.mark.asyncio
async def test_service_rolls_back_state_and_empty_session_when_start_fails():
    reports = FakeReports()
    collector = FakeCollector(start_error=RuntimeError('start failed'))
    service = CollectionService({'android': collector}, reports)

    with pytest.raises(RuntimeError, match='start failed'):
        await service.start('com.example.game', 'android', 'device-2', 1000, 0, True)

    assert service.get_status()['state'] == 'idle'
    assert reports.sessions == {}


@pytest.mark.asyncio
async def test_service_stop_is_idempotent_and_preserves_selected_device():
    collector = FakeCollector()
    service = CollectionService({'android': collector}, FakeReports())
    await service.start('com.example.game', 'android', 'device-2', 1000, 0, False)

    first = await service.stop()
    second = await service.stop()

    assert first['state'] == 'idle'
    assert second['state'] == 'idle'
    assert collector.stopped == ['manual']
    assert collector.device_id == 'device-2'


@pytest.mark.asyncio
async def test_service_emits_scoped_data_and_stopped_events():
    events = []

    async def emit(name, payload):
        events.append((name, payload))

    collector = FakeCollector()
    service = CollectionService({'android': collector}, FakeReports(), emit=emit)
    started = await service.start('com.example.game', 'android', None, 1000, 0, False)
    await collector.on_stopped('duration')

    assert events[-1] == ('collection-stopped', {'sessionId': started['sessionId'], 'reason': 'duration'})
    assert service.get_status()['state'] == 'idle'
