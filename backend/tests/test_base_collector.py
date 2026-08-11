import asyncio

import pytest

from collectors.base import BaseCollector


class StubCollector(BaseCollector):
    def __init__(self):
        super().__init__()
        self.prepared = 0
        self.cleaned = 0
        self.rounds = 0

    async def check_available(self):
        return {'available': True}

    async def list_devices(self):
        return []

    async def get_device_info(self):
        return {'model': 'stub'}

    async def _prepare_collection(self):
        self.prepared += 1

    async def collect_once(self):
        self.rounds += 1
        return {'round': self.rounds}

    async def _cleanup_collection(self):
        self.cleaned += 1


@pytest.mark.asyncio
async def test_base_collector_runs_prepare_loop_and_async_cleanup():
    collector = StubCollector()
    received = []
    await collector.start_collecting('pkg', received.append, interval_ms=10)
    await asyncio.sleep(0.03)
    await collector.stop_collecting()

    assert collector.prepared == 1
    assert collector.cleaned == 1
    assert received
    assert collector.is_collecting is False


@pytest.mark.asyncio
async def test_base_collector_duration_notifies_once_and_keeps_device():
    collector = StubCollector()
    collector.set_device('device-2')
    reasons = []

    async def stopped(reason):
        reasons.append(reason)

    await collector.start_collecting('pkg', lambda data: None, interval_ms=10, duration_ms=20, on_stopped=stopped)
    await asyncio.sleep(0.06)
    await collector.stop_collecting()

    assert reasons == ['duration']
    assert collector.device_id == 'device-2'
