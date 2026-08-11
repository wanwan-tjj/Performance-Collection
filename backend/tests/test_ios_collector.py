import asyncio
import threading

import pytest

from collectors.ios import IOSCollector


def test_ios_data_marks_unsupported_and_available_metrics():
    collector = IOSCollector()
    collector._latest = {
        'fps': {'fps': 60},
        'cpu': {'value': 10},
        'gpu': {'device': 20},
        'memory': {'value': 100},
        'network': {'downFlow': 1},
    }

    data = collector._build_data_point()

    assert data['_meta']['metrics']['fps']['valid'] is True
    assert data['_meta']['metrics']['temperature'] == {'valid': False, 'source': 'tidevice', 'reason': 'unsupported'}
    assert data['_meta']['metrics']['battery'] == {'valid': False, 'source': 'tidevice', 'reason': 'unsupported'}


@pytest.mark.asyncio
async def test_ios_cleanup_stops_tidevice_off_event_loop_thread():
    collector = IOSCollector()
    thread_ids = []
    main_thread = threading.get_ident()
    collector._stop_tidevice_perf = lambda: thread_ids.append(threading.get_ident())

    await collector._cleanup_collection()

    assert thread_ids
    assert thread_ids[0] != main_thread
