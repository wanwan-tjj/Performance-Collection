"""iOS performance collector using tidevice."""

import asyncio
import logging
import queue
import threading
import time
from datetime import datetime
from typing import Optional

from .base import BaseCollector

logger = logging.getLogger('gamescope')


class IOSCollector(BaseCollector):
    """Collects performance data from iOS devices via tidevice."""

    def __init__(self):
        super().__init__()
        self._device = None          # tidevice.Device instance
        self._perf = None            # tidevice.Performance instance
        self._stop_event = None      # threading.Event for stopping tidevice threads
        self._data_queue: queue.Queue = queue.Queue()
        self._latest: dict = {}      # latest data per DataType
        self._lock = threading.Lock()
        self._collect_count = 0
        self._last_network = None    # for delta calculation

    # ========== Device Management ==========

    async def check_available(self) -> dict:
        try:
            import tidevice
            return {'available': True, 'version': getattr(tidevice, '__version__', 'unknown')}
        except ImportError:
            return {'available': False, 'error': 'tidevice not installed, run: pip install tidevice'}

    async def list_devices(self) -> list:
        try:
            import tidevice
            usbmux = tidevice.Usbmux()
            infos = usbmux.device_list()
            devices = []
            for info in infos:
                try:
                    d = tidevice.Device(udid=info.udid, usbmux=usbmux)
                    devices.append({
                        'id': info.udid,
                        'name': getattr(d, 'name', '') or '',
                        'model': getattr(d, 'market_name', '') or '',
                        'version': getattr(d, 'product_version', '') or '',
                        'connType': getattr(info, 'conn_type', '') or '',
                        'status': 'connected',
                    })
                except Exception:
                    devices.append({
                        'id': info.udid,
                        'name': '',
                        'model': '',
                        'version': '',
                        'connType': getattr(info, 'conn_type', '') or '',
                        'status': 'connected',
                    })
            return devices
        except Exception as exc:
            logger.warning('iOS device list error: %s', exc)
            return []

    async def get_device_info(self) -> Optional[dict]:
        if not self._device:
            return None
        try:
            d = self._device
            return {
                'model': getattr(d, 'market_name', '') or '',
                'name': getattr(d, 'name', '') or '',
                'iosVersion': getattr(d, 'product_version', '') or '',
                'udid': getattr(d, 'udid', '') or '',
                'productType': getattr(d, 'product_type', '') or '',
            }
        except Exception:
            return None

    # ========== Data Collection ==========

    def _on_perf_data(self, data_type, data: dict):
        """Thread-safe callback from tidevice threads."""
        with self._lock:
            self._latest[data_type.value] = data
        # Signal the asyncio loop that new data is available
        try:
            self._data_queue.put_nowait(data_type.value)
        except queue.Full:
            pass

    def _start_tidevice_perf(self, bundle_id: str):
        """Start tidevice performance monitoring (runs in a background thread)."""
        import tidevice
        from tidevice._perf import DataType

        if self.device_id:
            self._device = tidevice.Device(udid=self.device_id)
        else:
            devices = tidevice.Usbmux().device_list()
            if not devices:
                raise RuntimeError('No iOS device connected')
            self._device = tidevice.Device(udid=devices[0].udid)

        self._stop_event = threading.Event()
        self._perf = tidevice.Performance(self._device, [
            DataType.CPU,
            DataType.MEMORY,
            DataType.FPS,
            DataType.GPU,
            DataType.NETWORK,
        ])
        self._perf.start(bundle_id, callback=self._on_perf_data)

    def _stop_tidevice_perf(self):
        """Stop tidevice performance monitoring."""
        if self._perf:
            try:
                self._perf.stop()
            except Exception as exc:
                logger.error('Error stopping tidevice perf: %s', exc)
            self._perf = None
        if self._stop_event:
            self._stop_event.set()
            self._stop_event = None
        self._device = None

    # ========== Data Parsing ==========

    def _parse_fps(self) -> dict:
        with self._lock:
            raw = dict(self._latest.get('fps', {}) or {})
        fps = raw.get('fps', 0) or raw.get('value', 0) or 0
        if isinstance(fps, (int, float)) and fps > 0:
            return {
                'fps': round(fps),
                'avgFrameTime': round(1000 / fps, 2),
                'maxFrameTime': 0,
                'totalFrames': 0,
                'jankFrames': 0,
                'jankRate': 0,
                'percentile95': 0,
                'percentile99': 0,
                '_fpsMethod': 'tidevice',
            }
        return {
            'fps': 0, 'avgFrameTime': 0, 'maxFrameTime': 0,
            'totalFrames': 0, 'jankFrames': 0, 'jankRate': 0,
            'percentile95': 0, 'percentile99': 0,
            '_fpsMethod': 'tidevice',
        }

    def _parse_cpu(self) -> dict:
        with self._lock:
            raw = dict(self._latest.get('cpu', {}) or {})
        app_cpu = raw.get('value', 0)
        sys_cpu = raw.get('sys_value', 0)
        core_count = raw.get('count', 0)
        if isinstance(app_cpu, (int, float)):
            app_cpu = round(app_cpu, 2)
        else:
            app_cpu = 0
        if isinstance(sys_cpu, (int, float)):
            sys_cpu = round(sys_cpu, 2)
        else:
            sys_cpu = 0
        return {
            'app': app_cpu,
            'system': sys_cpu,
            'total': app_cpu,
            'rawTotal': app_cpu,
            'coreCount': core_count or 0,
            'cores': [],
        }

    def _parse_gpu(self) -> dict:
        with self._lock:
            raw = dict(self._latest.get('gpu', {}) or {})
        device_util = raw.get('device', 0) or raw.get('value', 0) or 0
        renderer = raw.get('renderer', 0) or 0
        tiler = raw.get('tiler', 0) or 0
        if isinstance(device_util, (int, float)):
            device_util = round(device_util, 2)
        else:
            device_util = 0
        return {
            'usage': device_util,
            'freq': 0,
            'vendor': 'Apple GPU',
            'device': device_util,
            'renderer': renderer,
            'tiler': tiler,
            '_gpuMethod': 'tidevice',
        }

    def _parse_memory(self) -> dict:
        with self._lock:
            raw = dict(self._latest.get('memory', {}) or {})
        pss = raw.get('value', 0)
        rss = raw.get('rss_value', 0)
        if isinstance(pss, (int, float)):
            pss = round(pss, 2)
        else:
            pss = 0
        if isinstance(rss, (int, float)):
            rss = round(rss, 2)
        else:
            rss = 0
        return {
            'pss': pss,
            'rss': rss,
            'nativeHeap': 0,
            'dalvikHeap': 0,
            'systemTotal': 0,
            'systemAvail': 0,
            'systemUsage': 0,
        }

    def _parse_network(self) -> dict:
        with self._lock:
            raw = dict(self._latest.get('network', {}) or {})
        down = raw.get('downFlow', 0) or 0
        up = raw.get('upFlow', 0) or 0
        if isinstance(down, (int, float)):
            down = round(down, 2)
        if isinstance(up, (int, float)):
            up = round(up, 2)
        return {
            'latency': 0,
            'packetLoss': 0,
            'networkType': 'WiFi',
            'downFlow': down,
            'upFlow': up,
        }

    def _metric_status(self, metric):
        valid = bool(self._latest.get(metric))
        return {
            'valid': valid,
            'source': 'tidevice',
            'reason': None if valid else 'unavailable',
        }

    def _build_data_point(self) -> dict:
        """Assemble latest data into unified format matching Android."""
        return {
            'timestamp': int(time.time() * 1000),
            'time': datetime.now().isoformat(),
            'platform': 'ios',
            'fps': self._parse_fps(),
            'cpu': self._parse_cpu(),
            'gpu': self._parse_gpu(),
            'memory': self._parse_memory(),
            'temperature': {'cpu': 0, 'gpu': 0, 'battery': 0, 'thermalZones': []},
            'battery': {'level': 0, 'voltage': 0, 'current': 0, 'power': 0, 'status': 'N/A'},
            'network': self._parse_network(),
            '_meta': {
                'platform': 'ios',
                'fpsMethod': 'tidevice',
                'gpuMethod': 'tidevice',
                'deviceRooted': False,
                'gpuVendor': 'Apple GPU',
                'metrics': {
                    'fps': self._metric_status('fps'),
                    'cpu': self._metric_status('cpu'),
                    'gpu': self._metric_status('gpu'),
                    'memory': self._metric_status('memory'),
                    'temperature': {'valid': False, 'source': 'tidevice', 'reason': 'unsupported'},
                    'battery': {'valid': False, 'source': 'tidevice', 'reason': 'unsupported'},
                    'network': self._metric_status('network'),
                },
            },
        }

    # ========== Main Collection ==========

    async def collect_once(self) -> dict:
        return self._build_data_point()

    async def _prepare_collection(self):
        self._latest = {}
        self._last_network = None
        self._collect_count = 0
        try:
            await asyncio.to_thread(self._start_tidevice_perf, self.package_name)
        except Exception as exc:
            raise RuntimeError(f'Failed to start iOS performance monitoring: {exc}') from exc
        await asyncio.sleep(0.3)
        while not self._data_queue.empty():
            try:
                self._data_queue.get_nowait()
            except queue.Empty:
                break

    async def _cleanup_collection(self):
        self._latest = {}
        self._last_network = None
        try:
            await asyncio.to_thread(self._stop_tidevice_perf)
        except Exception as exc:
            logger.error('Error stopping tidevice: %s', exc)