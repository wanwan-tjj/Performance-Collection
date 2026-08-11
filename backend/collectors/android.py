"""Android performance collector using ADB commands."""

import asyncio
import logging
import re
import time
from datetime import datetime
from typing import Optional

from .android_modules import AdbClient
from .android_modules.fps import FpsCollectorMixin
from .android_modules.system_metrics import SystemMetricsCollectorMixin
from .base import BaseCollector

logger = logging.getLogger('gamescope')


class AndroidCollector(FpsCollectorMixin, SystemMetricsCollectorMixin, BaseCollector):
    """Collects performance data from Android devices via ADB."""

    def __init__(self):
        super().__init__()
        self._last_total_frames = 0
        self._last_fps_timestamp = 0
        self._last_gfx_stats = None
        self._last_gfx_stats_time = 0
        self._last_fps_value = None
        self._fps_null_count = 0
        self._collect_count = 0
        self._is_unity_game = False
        self._last_sf_surface = ''
        self._last_sf_frame = 0
        self._last_sf_frame_time = 0
        self._last_gpu_frames = 0
        self._last_gpu_frames_time = 0
        self._last_gpu_busy = 0
        self._last_gpu_total = 0
        self._last_gpu_time = 0
        self._last_activity_frames = 0
        self._last_activity_time = 0
        self._last_frame_time_for_gpu = 0
        self._fps_discovery_phase = True
        self._fps_discovery_round = 0
        self._fps_method_states = {}
        self._fps_method_fail_counts = {}
        self._fps_discovery_results = {}
        self._fps_method_success_history = {}  # 方法成功率追踪: {name: [bool, ...]}
        self._device_capabilities = None
        self._prev_cpu_stats = None  # 存储上一次 /proc/stat 读数，用于增量计算
        self.adb_client = AdbClient(max_concurrency=4)

    def set_device(self, device_id: str):
        super().set_device(device_id)
        self.adb_client.set_device(self.device_id)

    # ========== ADB Helpers ==========

    def _adb(self, cmd: str) -> str:
        if self.device_id:
            return f'adb -s {self.device_id} {cmd}'
        return f'adb {cmd}'

    async def _exec_adb(self, cmd: str, timeout: float = 8.0) -> str:
        self.adb_client.set_device(self.device_id)
        return await self.adb_client.execute_legacy(cmd, timeout=timeout)

    async def _adb_shell(self, cmd: str, timeout: float = 3.0) -> str:
        self.adb_client.set_device(self.device_id)
        return await self.adb_client.shell(cmd, timeout=timeout)

    async def _adb_shell_no_error(self, cmd: str, timeout: float = 2.0) -> str:
        try:
            return await self._adb_shell(cmd, timeout=timeout)
        except Exception:
            return ''

    # ========== Device Management ==========

    async def check_available(self) -> dict:
        try:
            stdout = await self._exec_adb('adb version', timeout=8.0)
            version = stdout.split('\n')[0].strip()
            try:
                await self._exec_adb('adb start-server', timeout=5.0)
            except Exception as e:
                return {'available': False, 'error': f'ADB Server \u542f\u52a8\u5931\u8d25: {e}'}
            return {'available': True, 'version': version}
        except Exception as e:
            return {'available': False, 'error': str(e)}

    async def list_devices(self) -> list:
        try:
            stdout = await self._exec_adb('adb devices', timeout=5.0)
            lines = stdout.split('\n')[1:]
            devices = []
            for line in lines:
                line = line.strip()
                if not line:
                    continue
                parts = line.split('\t')
                if len(parts) >= 2:
                    devices.append({
                        'id': parts[0],
                        'status': parts[1],
                        'isWireless': ':' in parts[0],
                    })
            return devices
        except Exception as e:
            logger.warning('[ADB] list_devices error: %s', e)
            return []

    async def connect_wireless(self, ip: str, port: int = 5555) -> dict:
        try:
            stdout = await self._exec_adb(f'adb connect {ip}:{port}', timeout=10.0)
            trimmed = stdout.strip()
            if 'connected' in trimmed or 'already connected' in trimmed:
                self.device_id = f'{ip}:{port}'
                return {'success': True, 'message': trimmed, 'deviceId': self.device_id}
            return {'success': False, 'message': trimmed}
        except asyncio.TimeoutError:
            return {'success': False, 'message': 'ADB \u8fde\u63a5\u8d85\u65f6\uff0810\u79d2\uff09'}
        except Exception as e:
            return {'success': False, 'message': str(e)}

    async def disconnect_wireless(self, ip: str, port: int = 5555) -> dict:
        try:
            stdout = await self._exec_adb(f'adb disconnect {ip}:{port}', timeout=10.0)
            if self.device_id == f'{ip}:{port}':
                self.device_id = ''
            return {'success': True, 'message': stdout.strip()}
        except asyncio.TimeoutError:
            return {'success': False, 'message': 'ADB \u65ad\u5f00\u8d85\u65f6\uff0810\u79d2\uff09'}
        except Exception as e:
            return {'success': False, 'message': str(e)}

    async def get_device_info(self) -> Optional[dict]:
        async def _try_get():
            model, android, brand, sdk = await asyncio.gather(
                self._adb_shell('getprop ro.product.model'),
                self._adb_shell('getprop ro.build.version.release'),
                self._adb_shell('getprop ro.product.brand'),
                self._adb_shell('getprop ro.build.version.sdk'),
            )
            return {
                'model': model.strip(),
                'androidVersion': android.strip(),
                'brand': brand.strip(),
                'sdkVersion': sdk.strip(),
            }
        try:
            return await _try_get()
        except Exception:
            # 不静默回退到默认设备：绑定设备不可达时返回 None，
            # 由服务层判定启动失败并回滚，避免对错误设备采集
            return None

    async def restart_adb_server(self) -> dict:
        try:
            await self._exec_adb('adb kill-server', timeout=5.0)
            await asyncio.sleep(1)
            stdout = await self._exec_adb('adb start-server', timeout=10.0)
            return {'success': True, 'message': 'ADB \u670d\u52a1\u5668\u5df2\u91cd\u542f', 'detail': stdout.strip()}
        except Exception as e:
            return {'success': False, 'message': 'ADB \u670d\u52a1\u5668\u91cd\u542f\u5931\u8d25', 'detail': str(e)}


    # ========== Device Capabilities ==========

    async def _collect_device_capabilities(self):
        if self._device_capabilities:
            return self._device_capabilities
        caps = {'gpuVendor': '', 'gpuModel': '', 'deviceRooted': False,
                'hasSysfsGPU': False, 'androidVersion': ''}
        try:
            try:
                stdout = await self._exec_adb(
                    self._adb('shell "dumpsys SurfaceFlinger 2>/dev/null | grep -i GLES | head -1"')
                )
            except Exception:
                stdout = ''
            if stdout.strip():
                m = re.search(r'GLES:\s*(.+)', stdout, re.IGNORECASE) or re.search(r'renderer:\s*(.+)', stdout, re.IGNORECASE)
                if m:
                    caps['gpuModel'] = m.group(1).strip()
            try:
                stdout = await self._adb_shell('getprop ro.hardware')
                if stdout.strip():
                    caps['gpuModel'] = caps['gpuModel'] or stdout.strip()
            except Exception:
                pass
            gpu_lower = caps['gpuModel'].lower()
            if 'adreno' in gpu_lower:
                caps['gpuVendor'] = 'Qualcomm Adreno'
            elif 'mali' in gpu_lower:
                caps['gpuVendor'] = 'ARM Mali'
            elif 'powervr' in gpu_lower:
                caps['gpuVendor'] = 'PowerVR'
            elif 'tegra' in gpu_lower:
                caps['gpuVendor'] = 'NVIDIA Tegra'
            elif caps['gpuModel']:
                caps['gpuVendor'] = caps['gpuModel']
            try:
                await self._adb_shell('su -c id')
                caps['deviceRooted'] = True
            except Exception:
                caps['deviceRooted'] = False
            try:
                await self._adb_shell('test -r /sys/class/kgsl/kgsl-3d0/gpubusy && echo ok || echo fail')
                caps['hasSysfsGPU'] = True
            except Exception:
                try:
                    await self._adb_shell('test -r /sys/class/misc/mali0/device/utilization && echo ok || echo fail')
                    caps['hasSysfsGPU'] = True
                except Exception:
                    caps['hasSysfsGPU'] = False
            try:
                stdout = await self._adb_shell('getprop ro.build.version.release')
                caps['androidVersion'] = stdout.strip()
            except Exception:
                pass
            self._device_capabilities = caps
        except Exception:
            self._device_capabilities = caps
        return caps

    # ========== Main Collection ==========

    async def _safe_collect(self, coro, timeout: float, fallback):
        try:
            return await asyncio.wait_for(coro, timeout=timeout), None
        except asyncio.TimeoutError:
            return fallback, 'timeout'
        except Exception:
            return fallback, 'command_error'

    async def _timed_collect(self, name, coro, timeout, fallback):
        started = time.perf_counter()
        data, reason = await self._safe_collect(coro, timeout, fallback)
        return name, data, reason, round((time.perf_counter() - started) * 1000, 2)

    async def collect_once(self) -> dict:
        started = time.perf_counter()
        command_start = self.adb_client.command_count
        collected = await asyncio.gather(
            self._timed_collect('fps', self._collect_fps(), 6.0, self._empty_fps('timeout')),
            self._timed_collect('cpu', self._collect_cpu(), 3.0, {'app': 0, 'system': 0, 'total': 0, 'rawTotal': 0, 'coreCount': 0, 'cores': []}),
            self._timed_collect('gpu', self._collect_gpu(), 4.0, {'usage': 0, 'freq': 0, 'vendor': '', '_gpuMethod': 'timeout'}),
            self._timed_collect('memory', self._collect_memory(), 3.0, {'pss': 0, 'rss': 0, 'nativeHeap': 0, 'dalvikHeap': 0, 'systemTotal': 0, 'systemAvail': 0, 'systemUsage': 0}),
            self._timed_collect('temperature', self._collect_temperature(), 4.0, {'cpu': 0, 'gpu': 0, 'battery': 0, 'thermalZones': []}),
            self._timed_collect('battery', self._collect_battery(), 2.0, {'level': 0, 'voltage': 0, 'current': 0, 'power': 0, 'status': 'Unknown', 'temperature': 0}),
            self._timed_collect('network', self._collect_network(), 3.0, {'latency': -1, 'packetLoss': 100, 'networkType': 'Timeout'}),
        )
        values = {name: data for name, data, _, _ in collected}
        reasons = {name: reason for name, _, reason, _ in collected}
        durations = {name: duration for name, _, _, duration in collected}
        fps, cpu, gpu, memory, temperature, battery, network = (
            values[name] for name in ('fps', 'cpu', 'gpu', 'memory', 'temperature', 'battery', 'network')
        )
        if reasons['fps'] is None and fps.get('_fpsMethod') == 'timeout':
            reasons['fps'] = 'timeout'
        if reasons['gpu'] is None and gpu.get('_gpuMethod') == 'timeout':
            reasons['gpu'] = 'timeout'
        if reasons['network'] is None and network.get('networkType') == 'Timeout':
            reasons['network'] = 'timeout'
        if fps and fps.get('avgFrameTime', 0) > 0:
            self._last_frame_time_for_gpu = fps['avgFrameTime']
        # 将 battery 温度注入 temperature（避免重复读取 dumpsys battery）；
        # 电池温度可用时温度指标即视为有效（thermal zone 扫描失败不阻塞显示）
        if temperature and battery:
            battery_temp = battery.get('temperature', 0)
            temperature['battery'] = battery_temp if battery_temp > 0 else temperature.get('battery', 0)
            if battery_temp > 0 and reasons['temperature'] is not None:
                reasons['temperature'] = None
        return {
            'timestamp': int(time.time() * 1000),
            'time': datetime.now().isoformat(),
            'fps': fps,
            'cpu': cpu,
            'gpu': gpu,
            'memory': memory,
            'temperature': temperature,
            'battery': battery,
            'network': network,
            '_meta': {
                'fpsMethod': fps.get('_fpsMethod', 'none') if fps else 'none',
                'gpuMethod': gpu.get('_gpuMethod', 'none') if gpu else 'none',
                'deviceRooted': (self._device_capabilities or {}).get('deviceRooted', False),
                'gpuVendor': (self._device_capabilities or {}).get('gpuVendor', ''),
                'adb': {
                    'commandCount': self.adb_client.command_count - command_start,
                    'peakConcurrency': self.adb_client.peak_concurrency,
                },
                'totalDurationMs': round((time.perf_counter() - started) * 1000, 2),
                'metricDurationsMs': durations,
                'metrics': {
                    name: {
                        'valid': reasons[name] is None,
                        'source': (
                            fps.get('_fpsMethod', 'none') if name == 'fps'
                            else gpu.get('_gpuMethod', 'none') if name == 'gpu'
                            else 'adb'
                        ),
                        'reason': reasons[name],
                    }
                    for name in values
                },
            },
        }

    def _empty_collect_data(self) -> dict:
        """返回默认空数据，用于超时或异常时保持前端数据流不断"""
        return {
            'timestamp': int(time.time() * 1000),
            'time': datetime.now().isoformat(),
            'fps': self._empty_fps('timeout'),
            'cpu': {'app': 0, 'system': 0, 'total': 0, 'rawTotal': 0, 'coreCount': 0, 'cores': []},
            'gpu': {'usage': 0, 'freq': 0, 'vendor': '', '_gpuMethod': 'timeout'},
            'memory': {'pss': 0, 'rss': 0, 'nativeHeap': 0, 'dalvikHeap': 0, 'systemTotal': 0, 'systemAvail': 0, 'systemUsage': 0},
            'temperature': {'cpu': 0, 'gpu': 0, 'battery': 0, 'thermalZones': []},
            'battery': {'level': 0, 'voltage': 0, 'current': 0, 'power': 0, 'status': 'Unknown', 'temperature': 0},
            'network': {'latency': -1, 'packetLoss': 100, 'networkType': 'Timeout'},
            '_meta': {'fpsMethod': 'timeout', 'gpuMethod': 'timeout', 'deviceRooted': False, 'gpuVendor': ''},
        }

    async def _prepare_collection(self):
        self._last_fps_value = None
        self._fps_null_count = 0
        self._collect_count = 0
        self._prev_cpu_stats = None
        await self._collect_device_capabilities()
        self._init_fps_states()
        self._is_unity_game = await self._detect_unity_game()

    async def _cleanup_collection(self):
        self._last_total_frames = 0
        self._last_fps_timestamp = 0
        self._last_gfx_stats = None
        self._last_gfx_stats_time = 0
        self._last_frame_time_for_gpu = 0
        self._last_fps_value = None
        self._fps_null_count = 0
        self._is_unity_game = False
        self._last_sf_surface = ''
        self._last_sf_frame = 0
        self._last_sf_frame_time = 0
        self._last_gpu_frames = 0
        self._last_gpu_frames_time = 0
        self._last_gpu_busy = 0
        self._last_gpu_total = 0
        self._last_gpu_time = 0
        self._last_activity_frames = 0
        self._last_activity_time = 0
        self._fps_discovery_phase = True
        self._fps_discovery_round = 0
        self._fps_method_states = {}
        self._fps_method_fail_counts = {}
        self._fps_discovery_results = {}
        self._fps_method_success_history = {}
        self._prev_cpu_stats = None
