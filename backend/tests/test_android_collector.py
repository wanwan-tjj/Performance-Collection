import pytest

from collectors.android import AndroidCollector
from collectors.android_modules.fps import FpsCollectorMixin
from collectors.android_modules.system_metrics import SystemMetricsCollectorMixin


def fps(value):
    return {'fps': value}


def test_android_collector_keeps_metric_methods_through_split_modules():
    assert issubclass(AndroidCollector, FpsCollectorMixin)
    assert issubclass(AndroidCollector, SystemMetricsCollectorMixin)
    assert AndroidCollector._collect_fps is FpsCollectorMixin._collect_fps
    assert AndroidCollector._collect_cpu is SystemMetricsCollectorMixin._collect_cpu
    assert AndroidCollector._collect_memory is SystemMetricsCollectorMixin._collect_memory


@pytest.mark.asyncio
async def test_split_metric_modules_share_collector_adb_client(monkeypatch):
    collector = AndroidCollector()
    collector.package_name = 'com.example.game'
    calls = []

    async def execute_legacy(command, timeout=8.0):
        calls.append((command, timeout))
        if 'dumpsys gfxinfo' in command and '===MEMMARKER===' not in command:
            return 'Total frames rendered: 10'
        return 'TOTAL PSS: 1024\n===MEMMARKER===\nMemTotal: 2048\nMemAvailable: 1024'

    monkeypatch.setattr(collector.adb_client, 'execute_legacy', execute_legacy)

    await collector._collect_fps_total_frames()
    memory = await collector._collect_memory()

    assert len(calls) == 2
    assert memory['pss'] == 1
    assert collector.adb_client._semaphore._value == 4


@pytest.mark.asyncio
async def test_fps_discovery_stops_after_first_successful_batch():
    collector = AndroidCollector()
    collector._fps_method_states = {name: 'unknown' for name in collector._fps_method_map()}
    calls = []

    async def method(name, result=None):
        calls.append(name)
        return result

    collector._fps_method_map = lambda: {
        'sf-clear': lambda: method('sf-clear', fps(60)),
        'sf-frame': lambda: method('sf-frame'),
        'sf': lambda: method('sf'),
        'framestats': lambda: method('framestats'),
        'totalframes': lambda: method('totalframes'),
        'stats': lambda: method('stats'),
        'sf-full': lambda: method('sf-full'),
        'window': lambda: method('window'),
        'activity': lambda: method('activity'),
        'gpu-counter': lambda: method('gpu-counter'),
    }

    result = await collector._run_discovery()

    assert result['_fpsMethod'] == 'sf-clear'
    assert calls == ['sf-clear', 'sf-frame', 'sf']


@pytest.mark.asyncio
async def test_get_device_info_returns_none_when_bound_device_unreachable(monkeypatch):
    """绑定设备不可达时返回 None，不得静默回退到默认设备"""
    collector = AndroidCollector()
    collector.set_device('192.168.1.199:9999')

    async def failing_shell(cmd, timeout=3.0):
        raise RuntimeError('device not found')

    monkeypatch.setattr(collector, '_adb_shell', failing_shell)

    info = await collector.get_device_info()

    assert info is None


@pytest.mark.asyncio
async def test_collect_cpu_parses_top_cpu_column_not_priority(monkeypatch):
    """top 输出应取 %CPU 列（TIME+ 前两列）而非误取 PR 列"""
    collector = AndroidCollector()
    collector.package_name = 'com.stillwater.ancientmyth.android'
    top_out = (
        'Tasks: 964 total, 3 running, 961 sleeping\n'
        '  PID USER         PR  NI VIRT  RES  SHR S[%CPU] %MEM     TIME+ ARGS\n'
        ' 7464 u0_a451      10 -10  24G 1.7G 360M S  200  12.1  62:19.73 com.stillwater.ancientmyth.android\n'
    )
    proc_stat = 'cpu  1000 0 1000 8000\n' + ''.join(f'cpu{i}  125 0 125 1000\n' for i in range(8))

    async def fake_exec(command, timeout=8.0):
        return top_out

    async def fake_shell(cmd, timeout=3.0):
        if 'cat /proc/stat' in cmd:
            return proc_stat
        return ''

    monkeypatch.setattr(collector.adb_client, 'execute_legacy', fake_exec)
    monkeypatch.setattr(collector.adb_client, 'shell', fake_shell)

    cpu = await collector._collect_cpu()

    # %CPU=200（2 核满载）除以 8 核 → 25%；若误取 PR=10 则只有 1.25
    assert cpu['app'] == 25.0
    assert cpu['coreCount'] == 8


@pytest.mark.asyncio
async def test_collect_once_includes_diagnostics_and_metric_validity(monkeypatch):
    collector = AndroidCollector()
    collector.adb_client.command_count = 7
    collector.adb_client.peak_concurrency = 3

    async def value(data):
        return data

    monkeypatch.setattr(collector, '_collect_fps', lambda: value({'fps': 60, 'avgFrameTime': 16.7, '_fpsMethod': 'sf'}))
    monkeypatch.setattr(collector, '_collect_cpu', lambda: value({'app': 10, 'system': 20}))
    monkeypatch.setattr(collector, '_collect_gpu', lambda: value({'usage': 30, '_gpuMethod': 'kgsl'}))
    monkeypatch.setattr(collector, '_collect_memory', lambda: value({'pss': 100}))
    monkeypatch.setattr(collector, '_collect_temperature', lambda: value({'cpu': 40}))
    monkeypatch.setattr(collector, '_collect_battery', lambda: value({'level': 80}))
    monkeypatch.setattr(collector, '_collect_network', lambda: value({'latency': 20}))

    data = await collector.collect_once()

    assert data['_meta']['adb']['commandCount'] == 0
    assert data['_meta']['adb']['peakConcurrency'] == 3
    assert data['_meta']['totalDurationMs'] >= 0
    assert set(data['_meta']['metricDurationsMs']) == {'fps', 'cpu', 'gpu', 'memory', 'temperature', 'battery', 'network'}
    assert data['_meta']['metrics']['fps'] == {'valid': True, 'source': 'sf', 'reason': None}


@pytest.mark.asyncio
async def test_collect_once_marks_metric_fallbacks_invalid(monkeypatch):
    collector = AndroidCollector()

    async def value(data):
        return data

    monkeypatch.setattr(collector, '_collect_fps', lambda: value({'fps': 0, 'avgFrameTime': 0, '_fpsMethod': 'timeout'}))
    monkeypatch.setattr(collector, '_collect_cpu', lambda: value({'app': 0, 'system': 0}))
    monkeypatch.setattr(collector, '_collect_gpu', lambda: value({'usage': 0, '_gpuMethod': 'timeout'}))
    monkeypatch.setattr(collector, '_collect_memory', lambda: value({'pss': 0}))
    monkeypatch.setattr(collector, '_collect_temperature', lambda: value({'cpu': 0}))
    monkeypatch.setattr(collector, '_collect_battery', lambda: value({'level': 0, 'status': 'Unknown'}))
    monkeypatch.setattr(collector, '_collect_network', lambda: value({'latency': -1, 'networkType': 'Timeout'}))

    data = await collector.collect_once()

    assert data['_meta']['metrics']['fps']['reason'] == 'timeout'
    assert data['_meta']['metrics']['gpu']['reason'] == 'timeout'
    assert data['_meta']['metrics']['network']['reason'] == 'timeout'
