"""Base collector abstract class for performance data collection."""

import asyncio
import inspect
import logging
import time
from abc import ABC, abstractmethod
from datetime import datetime
from typing import Callable, Optional

logger = logging.getLogger('gamescope')


class BaseCollector(ABC):
    def __init__(self):
        self.is_collecting = False
        self.package_name = ''
        self.device_id = ''
        self.interval_ms = 1000
        self.data_callback: Optional[Callable] = None
        self._on_stopped: Optional[Callable] = None
        self._task: Optional[asyncio.Task] = None
        self._stop_timer: Optional[asyncio.Task] = None
        self._collecting = False
        self._stop_lock = asyncio.Lock()

    @abstractmethod
    async def check_available(self) -> dict:
        ...

    @abstractmethod
    async def list_devices(self) -> list:
        ...

    @abstractmethod
    async def get_device_info(self) -> Optional[dict]:
        ...

    def set_device(self, device_id: str):
        self.device_id = device_id or ''

    async def _prepare_collection(self):
        return None

    async def _cleanup_collection(self):
        return None

    def _empty_collect_data(self) -> dict:
        return {
            'timestamp': int(time.time() * 1000),
            'time': datetime.now().isoformat(),
            'fps': {'fps': 0, 'avgFrameTime': 0, 'maxFrameTime': 0, 'totalFrames': 0,
                    'jankFrames': 0, 'jankRate': 0, 'percentile95': 0, 'percentile99': 0,
                    '_fpsMethod': 'timeout'},
            'cpu': {'app': 0, 'system': 0, 'total': 0, 'rawTotal': 0, 'coreCount': 0, 'cores': []},
            'gpu': {'usage': 0, 'freq': 0, 'vendor': '', '_gpuMethod': 'timeout'},
            'memory': {'pss': 0, 'rss': 0, 'nativeHeap': 0, 'dalvikHeap': 0, 'systemTotal': 0, 'systemAvail': 0, 'systemUsage': 0},
            'temperature': {'cpu': 0, 'gpu': 0, 'battery': 0, 'thermalZones': []},
            'battery': {'level': 0, 'voltage': 0, 'current': 0, 'power': 0, 'status': 'Unknown'},
            'network': {'latency': -1, 'packetLoss': 100, 'networkType': 'Timeout'},
            '_meta': {'fpsMethod': 'timeout', 'gpuMethod': 'timeout', 'deviceRooted': False, 'gpuVendor': ''},
        }

    async def collect_once(self) -> dict:
        raise NotImplementedError

    async def _invoke(self, callback, *args):
        if not callback:
            return
        result = callback(*args)
        if inspect.isawaitable(result):
            await result

    async def start_collecting(
        self,
        package_name: str,
        callback: Callable,
        interval_ms: int = 1000,
        duration_ms: int = 0,
        on_stopped: Optional[Callable] = None,
    ) -> bool:
        if self.is_collecting:
            return False
        self.package_name = package_name
        self.interval_ms = interval_ms
        self.data_callback = callback
        self._on_stopped = on_stopped
        self.is_collecting = True
        try:
            await self._prepare_collection()
        except Exception:
            self.is_collecting = False
            self.package_name = ''
            self.data_callback = None
            self._on_stopped = None
            raise

        async def loop():
            next_start = asyncio.get_running_loop().time()
            consecutive_timeouts = 0
            while self.is_collecting:
                now = asyncio.get_running_loop().time()
                if now < next_start:
                    await asyncio.sleep(next_start - now)
                next_start += self.interval_ms / 1000
                if self._collecting:
                    continue
                self._collecting = True
                try:
                    data = await asyncio.wait_for(self.collect_once(), timeout=8.0)
                    if self.is_collecting:
                        await self._invoke(self.data_callback, data)
                    consecutive_timeouts = 0
                except asyncio.CancelledError:
                    raise
                except asyncio.TimeoutError:
                    consecutive_timeouts += 1
                    logger.warning('[Collection] Round timed out (consecutive: %s)', consecutive_timeouts)
                    if consecutive_timeouts >= 5 and self.is_collecting:
                        await self._invoke(self.data_callback, self._empty_collect_data())
                except Exception as exc:
                    logger.error('Collection error: %s', exc)
                    consecutive_timeouts = 0
                finally:
                    self._collecting = False
                if asyncio.get_running_loop().time() > next_start:
                    next_start = asyncio.get_running_loop().time()

        self._task = asyncio.create_task(loop())
        if duration_ms > 0:
            async def auto_stop():
                await asyncio.sleep(duration_ms / 1000)
                await self.stop_collecting('duration')
            self._stop_timer = asyncio.create_task(auto_stop())
        return True

    async def stop_collecting(self, reason='manual'):
        async with self._stop_lock:
            if not self.is_collecting and self._task is None:
                return False
            self.is_collecting = False
            current = asyncio.current_task()
            task = self._task
            timer = self._stop_timer
            self._task = None
            self._stop_timer = None
            if task and task is not current:
                task.cancel()
            if timer and timer is not current:
                timer.cancel()
            await self._cleanup_collection()
            self.package_name = ''
            self.data_callback = None
            callback = self._on_stopped
            self._on_stopped = None
            await self._invoke(callback, reason)
            return True

    async def set_duration(self, duration_ms: int):
        """(Re)schedule the auto-stop timer for an already-running collection.

        运行中的采集任务直接调整时长（0 表示取消定时自动停止），无需重启。
        """
        async with self._stop_lock:
            timer = self._stop_timer
            self._stop_timer = None
            if timer is not None:
                timer.cancel()
            if duration_ms > 0 and self.is_collecting:
                async def auto_stop():
                    await asyncio.sleep(duration_ms / 1000)
                    await self.stop_collecting('duration')
                self._stop_timer = asyncio.create_task(auto_stop())

    def get_status(self) -> dict:
        return {
            'isCollecting': self.is_collecting,
            'packageName': self.package_name,
            'deviceId': self.device_id,
            'intervalMs': self.interval_ms,
        }
