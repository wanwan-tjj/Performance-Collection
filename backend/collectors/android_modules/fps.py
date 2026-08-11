import asyncio
import math
import re
import time


class FpsCollectorMixin:
    _fps_discovery_cache = {}

    def _parse_sf_layer_name(self, raw_line: str) -> str:
        trimmed = raw_line.strip()
        m = re.match(
            r'^RequestedLayerState\{(?:[a-f0-9]+\s+)?(.+?)(?:\s+parentId=|\s+relativeParentId=|\s+z=|\s*!\w+\}|$)',
            trimmed
        )
        if m:
            return m.group(1).strip()
        return trimmed

    # ========== FPS Discovery ==========

    async def _detect_unity_game(self) -> bool:
        try:
            stdout = await self._exec_adb(
                self._adb('shell "dumpsys SurfaceFlinger --list 2>/dev/null"')
            )
            raw_lines = [l for l in stdout.split('\n') if l.strip()]
            surfaces = [self._parse_sf_layer_name(l) for l in raw_lines]
            has_sv = any(
                'surfaceview' in s.lower() and (self.package_name in s or 'com.unity3d' in s)
                for s in surfaces
            )
            has_unity = any('unity' in s.lower() or 'com.unity3d' in s for s in surfaces)
            return has_sv or has_unity
        except Exception:
            return False

    def _init_fps_states(self):
        cache_key = (self.package_name, self.device_id)
        if cache_key in self._fps_discovery_cache:
            cached = self._fps_discovery_cache[cache_key]
            # 缓存缩短至 5 分钟，避免陈旧数据导致连续采集失败
            cache_age = time.time() - cached.get('_cached_at', 0)
            if cache_age < 300:
                states = {k: v for k, v in cached.items() if not k.startswith('_')}
                active = [n for n, s in states.items() if s == 'active']
                # 如果缓存中所有方法都是 disabled，说明上次采集全部失败，重新 discovery
                if not active:
                    del self._fps_discovery_cache[cache_key]
                else:
                    self._fps_method_states = states
                    self._fps_discovery_phase = False
                    return
            else:
                del self._fps_discovery_cache[cache_key]

        all_methods = ['sf-clear', 'sf-frame', 'sf', 'sf-full', 'framestats', 'totalframes',
                       'stats', 'window', 'activity', 'gpu-counter']
        for m in all_methods:
            self._fps_method_states[m] = 'unknown'
            self._fps_method_fail_counts[m] = 0
            self._fps_method_success_history[m] = []
        caps = self._device_capabilities or {}
        if not caps.get('deviceRooted'):
            self._fps_method_states['gpu-counter'] = 'disabled'
        self._fps_discovery_phase = True
        self._fps_discovery_round = 0
        self._fps_discovery_results = {}

    # ========== FPS Entry ==========

    async def _collect_fps(self) -> dict:
        self._collect_count += 1
        try:
            best = await self._run_discovery() if self._fps_discovery_phase else await self._collect_fps_normal()
            if best:
                self._last_fps_value = best
                self._fps_null_count = 0
            if not best:
                self._fps_null_count += 1
                if self._last_fps_value and self._fps_null_count <= 3:
                    cached = dict(self._last_fps_value)
                    cached['_fpsMethod'] = 'cached'
                    return cached
                return self._empty_fps('none')
            return best
        except Exception:
            self._fps_null_count += 1
            if self._last_fps_value and self._fps_null_count <= 3:
                cached = dict(self._last_fps_value)
                cached['_fpsMethod'] = 'cached'
                return cached
            return self._empty_fps('none')

    @staticmethod
    def _empty_fps(method: str = 'none') -> dict:
        return {'fps': 0, 'avgFrameTime': 0, 'maxFrameTime': 0, 'totalFrames': 0,
                'jankFrames': 0, 'jankRate': 0, 'percentile95': 0, 'percentile99': 0,
                '_fpsMethod': method}

    # ========== FPS Discovery ==========

    async def _run_discovery(self):
        self._fps_discovery_round += 1
        DISCOVERY_ROUNDS = 3
        method_map = self._fps_method_map()
        unknown = [m for m in method_map if self._fps_method_states.get(m) == 'unknown']
        if not unknown:
            self._fps_discovery_phase = False
            return await self._collect_fps_normal()

        batches = [
            ['sf-clear', 'sf-frame', 'sf'],
            ['framestats', 'totalframes', 'stats'],
            ['sf-full', 'window', 'activity'],
            ['gpu-counter'],
        ]
        results = []
        for batch in batches:
            names = [name for name in batch if name in unknown]
            if not names:
                continue
            gathered = await asyncio.gather(*(method_map[name]() for name in names), return_exceptions=True)
            batch_results = [
                (name, None if isinstance(result, Exception) else result)
                for name, result in zip(names, gathered)
            ]
            results.extend(batch_results)
            if self._pick_best(batch_results):
                break

        for name, result in results:
            if name not in self._fps_discovery_results:
                self._fps_discovery_results[name] = {'valid': 0, 'total': 0}
            self._fps_discovery_results[name]['total'] += 1
            if result and 0 < result.get('fps', 0) <= 120:
                self._fps_discovery_results[name]['valid'] += 1

        if self._fps_discovery_round >= DISCOVERY_ROUNDS:
            self._finalize_discovery()
            self._fps_discovery_phase = False
        return self._pick_best(results)

    def _finalize_discovery(self):
        for name, stats in self._fps_discovery_results.items():
            self._fps_method_states[name] = 'active' if stats['valid'] > 0 else 'disabled'
        for name, state in self._fps_method_states.items():
            if state == 'unknown':
                self._fps_method_states[name] = 'disabled'
        # 缓存 discovery 结果（带时间戳）
        cache_key = (self.package_name, self.device_id)
        cached = self._fps_method_states.copy()
        cached['_cached_at'] = time.time()
        self._fps_discovery_cache[cache_key] = cached

    def _pick_best(self, results):
        priority = ['sf-clear', 'sf-frame', 'sf', 'sf-full', 'framestats', 'totalframes',
                    'stats', 'window', 'activity', 'gpu-counter']
        valid = [(n, r) for n, r in results if r and 0 < r.get('fps', 0) <= 120]
        for p in priority:
            for n, r in valid:
                if n == p:
                    result = dict(r)
                    result['_fpsMethod'] = n
                    return result
        return None

    async def _collect_fps_normal(self):
        priority = ['sf-clear', 'sf-frame', 'sf', 'sf-full', 'framestats', 'totalframes',
                    'stats', 'window', 'activity', 'gpu-counter']
        DISABLE_THRESHOLD = 3
        FAST_FAIL_WINDOW = 5
        active = [n for n, s in self._fps_method_states.items() if s == 'active']
        if not active:
            # 所有方法都失效了，清除缓存重新 discovery
            cache_key = (self.package_name, self.device_id)
            if cache_key in self._fps_discovery_cache:
                del self._fps_discovery_cache[cache_key]
            self._fps_discovery_phase = True
            self._fps_discovery_round = 0
            self._fps_discovery_results = {}
            for m in priority:
                self._fps_method_states[m] = 'unknown'
                self._fps_method_fail_counts[m] = 0
                self._fps_method_success_history[m] = []
            caps = self._device_capabilities or {}
            if not caps.get('deviceRooted'):
                self._fps_method_states['gpu-counter'] = 'disabled'
            return None
        method_map = self._fps_method_map()
        sorted_active = [p for p in priority if p in active]
        results = []
        for name in sorted_active:
            if results and name != sorted_active[0]:
                primary = sorted_active[0]
                hist = self._fps_method_success_history.get(primary, [])
                recent = hist[-FAST_FAIL_WINDOW:] if len(hist) >= FAST_FAIL_WINDOW else hist
                if recent and sum(recent) / len(recent) >= 0.7:
                    break
            try:
                result = await method_map[name]()
                results.append((name, result))
                if result and 0 < result.get('fps', 0) <= 120:
                    break
            except Exception:
                results.append((name, None))

        for name, result in results:
            success = bool(result and 0 < result.get('fps', 0) <= 120)
            hist = self._fps_method_success_history.setdefault(name, [])
            hist.append(success)
            if len(hist) > 20:
                hist.pop(0)
            if success:
                self._fps_method_fail_counts[name] = 0
            else:
                self._fps_method_fail_counts[name] = self._fps_method_fail_counts.get(name, 0) + 1
                if self._fps_method_fail_counts[name] >= DISABLE_THRESHOLD:
                    self._fps_method_states[name] = 'disabled'

        for p in priority:
            for n, r in results:
                if n == p and r and r.get('fps', 0) > 0:
                    result = dict(r)
                    result['_fpsMethod'] = n
                    return result
        return None

    def _fps_method_map(self):
        return {
            'sf-clear': self._collect_fps_sf_clear,
            'sf-frame': self._collect_fps_sf_framecount,
            'sf': self._collect_fps_sf,
            'sf-full': self._collect_fps_sf_full,
            'framestats': self._collect_fps_framestats,
            'totalframes': self._collect_fps_total_frames,
            'stats': self._collect_fps_gfxinfo_stats,
            'window': self._collect_fps_dumpsys_window,
            'activity': self._collect_fps_activity,
            'gpu-counter': self._collect_fps_gpu_counter,
        }

    # ========== FPS Methods (1-10) ==========

    async def _collect_fps_sf_clear(self):
        if not self._last_sf_surface:
            return None
        try:
            await self._exec_adb(
                self._adb(f'shell "dumpsys SurfaceFlinger --latency-clear \\"{self._last_sf_surface}\\" 2>/dev/null"')
            )
            await asyncio.sleep(0.2)
            stdout = await self._exec_adb(
                self._adb(f'shell "dumpsys SurfaceFlinger --latency \\"{self._last_sf_surface}\\" 2>/dev/null"')
            )
            lines = [l for l in stdout.split('\n') if l.strip()]
            if len(lines) <= 1:
                return None
            timestamps = []
            for i in range(1, len(lines)):
                parts = lines[i].strip().split()
                if len(parts) >= 3:
                    actual = int(parts[2])
                    if actual > 0:
                        timestamps.append(actual)
            if len(timestamps) >= 2:
                frame_times = []
                for i in range(1, len(timestamps)):
                    ft = (timestamps[i] - timestamps[i - 1]) / 1_000_000
                    if 0 < ft < 100:
                        frame_times.append(ft)
                if frame_times:
                    return self._calc_fps_metrics(frame_times)
            return None
        except Exception:
            return None

    async def _collect_fps_sf_framecount(self):
        """通过 SurfaceFlinger 层帧计数器采样 FPS。

        适用于 BLAST 管线（Android 14+）下 --latency 无帧时间戳数据的设备
        （如 MIUI/HyperOS）：直接从层 dump 的 frame= 计数读取已呈现帧数，
        用两次采样差值除以时间间隔得到实时帧率。
        首次采样会做一次双采样引导，之后每次只需单次采样。
        """
        try:
            frame = await self._read_sf_frame_number()
            if frame <= 0:
                return None
            now = time.time()

            # 已有基线：单次采样 + 差值
            if self._last_sf_frame > 0 and self._last_sf_frame_time > 0:
                elapsed = now - self._last_sf_frame_time
                delta = frame - self._last_sf_frame
                if delta < 0:
                    # 帧计数回绕（surface 重建），重置基线
                    self._last_sf_frame = frame
                    self._last_sf_frame_time = now
                    return None
                if delta > 0 and elapsed >= 0.3:
                    fps = round(delta / elapsed)
                    if 0 < fps <= 120:
                        self._last_sf_frame = frame
                        self._last_sf_frame_time = now
                        return {'fps': min(fps, 120), 'avgFrameTime': round(1000 / fps, 2),
                                'maxFrameTime': 0, 'totalFrames': delta,
                                'jankFrames': 0, 'jankRate': 0,
                                'percentile95': 0, 'percentile99': 0}

            # 首次采样：双采样引导，立即产出有效值
            if self._last_sf_frame <= 0:
                await asyncio.sleep(0.5)
                frame2 = await self._read_sf_frame_number()
                if frame2 > frame:
                    delta = frame2 - frame
                    fps = round(delta / 0.5)
                    if 0 < fps <= 120:
                        self._last_sf_frame = frame2
                        self._last_sf_frame_time = now + 0.5
                        return {'fps': min(fps, 120), 'avgFrameTime': round(1000 / fps, 2),
                                'maxFrameTime': 0, 'totalFrames': delta,
                                'jankFrames': 0, 'jankRate': 0,
                                'percentile95': 0, 'percentile99': 0}

            self._last_sf_frame = frame
            self._last_sf_frame_time = now
            return None
        except Exception:
            return None

    async def _read_sf_frame_number(self) -> int:
        """读取游戏层 SurfaceFlinger 的已呈现帧计数 frame=，无匹配返回 0。"""
        try:
            pkg = self.package_name
            # 设备端 grep 过滤，减小 adb 传输量；grep -A3 抓取层的 visible reason 行
            cmd = (
                f'shell "dumpsys SurfaceFlinger 2>/dev/null | '
                f"grep -A3 'SurfaceView\\[{pkg}' | "
                f"grep -oE 'frame=[0-9]+' | head -1\""
            )
            stdout = await self._exec_adb(self._adb(cmd), timeout=6.0)
            m = re.search(r'frame=(\d+)', stdout)
            return int(m.group(1)) if m else 0
        except Exception:
            return 0

    async def _collect_fps_sf(self):
        try:
            stdout = await self._exec_adb(
                self._adb('shell "dumpsys SurfaceFlinger --list 2>/dev/null"')
            )
            raw_lines = [l for l in stdout.split('\n') if l.strip()]
            if not raw_lines:
                return None
            surfaces = [self._parse_sf_layer_name(l) for l in raw_lines]
            candidates = []
            seen = set()

            def _add(s):
                if s not in seen:
                    seen.add(s)
                    candidates.append(s)

            for s in surfaces:
                if 'surfaceview' in s.lower() and self.package_name in s:
                    _add(s)
            for s in surfaces:
                if self.package_name in s and 'com.unity3d.player' in s and \
                   'surfaceview' not in s.lower():
                    _add(s)
            for s in surfaces:
                if ('unity' in s.lower() or 'com.unity3d.player' in s):
                    _add(s)
            for s in surfaces:
                if self.package_name in s:
                    _add(s)
            # 限制候选数量，避免逐个 --latency 调用导致采集超时
            candidates = candidates[:4]
            if not candidates:
                return None
            for target in candidates:
                try:
                    stdout = await self._exec_adb(
                        self._adb(f'shell "dumpsys SurfaceFlinger --latency \\"{target}\\" 2>/dev/null"')
                    )
                    lines = [l for l in stdout.split('\n') if l.strip()]
                    if len(lines) <= 1:
                        continue
                    timestamps = []
                    for i in range(1, len(lines)):
                        parts = lines[i].strip().split()
                        if len(parts) >= 3:
                            actual = int(parts[2])
                            if actual > 0:
                                timestamps.append(actual)
                    if len(timestamps) >= 2:
                        frame_times = []
                        for i in range(1, len(timestamps)):
                            ft = (timestamps[i] - timestamps[i - 1]) / 1_000_000
                            if 0 < ft < 100:
                                frame_times.append(ft)
                        if frame_times:
                            self._last_sf_surface = target
                            return self._calc_fps_metrics(frame_times)
                except Exception:
                    continue
            return None
        except Exception:
            return None

    async def _collect_fps_framestats(self):
        try:
            stdout = await self._exec_adb(
                self._adb(f'shell "dumpsys gfxinfo {self.package_name} framestats 2>/dev/null"')
            )
            lines = stdout.split('\n')
            in_stats = False
            frame_times = []
            for line in lines:
                if '---PROFILEDATA---' in line:
                    in_stats = True
                    continue
                if in_stats and line.startswith('---'):
                    break
                if in_stats and line.strip():
                    parts = line.strip().split(',')
                    if len(parts) >= 14:
                        vsync = int(parts[0])
                        completed = int(parts[13])
                        if vsync > 0 and completed > vsync:
                            frame_times.append((completed - vsync) / 1_000_000)
            if frame_times:
                return self._calc_fps_metrics(frame_times)
            return None
        except Exception:
            return None

    async def _collect_fps_total_frames(self):
        try:
            stdout = await self._exec_adb(
                self._adb(f'shell "dumpsys gfxinfo {self.package_name} 2>/dev/null"')
            )
            m = re.search(r'Total frames rendered:\s*(\d+)', stdout, re.IGNORECASE)
            if not m:
                return None
            current = int(m.group(1))
            now = int(time.time() * 1000)
            if self._last_total_frames > 0 and self._last_fps_timestamp > 0:
                diff = current - self._last_total_frames
                time_diff = (now - self._last_fps_timestamp) / 1000
                if diff < 0:
                    self._last_total_frames = current
                    self._last_fps_timestamp = now
                    return None
                if diff > 0 and time_diff > 0.1:
                    fps = round(diff / time_diff)
                    self._last_total_frames = current
                    self._last_fps_timestamp = now
                    return {'fps': min(fps, 120), 'avgFrameTime': round(1000 / fps, 2) if fps > 0 else 0,
                            'maxFrameTime': 0, 'totalFrames': diff, 'jankFrames': 0, 'jankRate': 0,
                            'percentile95': 0, 'percentile99': 0}
            self._last_total_frames = current
            self._last_fps_timestamp = now
            return None
        except Exception:
            return None

    async def _collect_fps_gfxinfo_stats(self):
        try:
            stdout = await self._exec_adb(
                self._adb(f'shell "dumpsys gfxinfo {self.package_name} 2>/dev/null"')
            )
            total_m = re.search(r'Total frames rendered:\s*(\d+)', stdout, re.IGNORECASE)
            if not total_m:
                return None
            current = int(total_m.group(1))
            now = int(time.time() * 1000)
            if self._last_gfx_stats and self._last_gfx_stats_time > 0:
                diff = current - self._last_gfx_stats['total']
                time_diff = (now - self._last_gfx_stats_time) / 1000
                if diff < 0:
                    self._last_gfx_stats = {'total': current}
                    self._last_gfx_stats_time = now
                    return None
                if diff > 0 and time_diff > 0.1:
                    fps = round(diff / time_diff)
                    self._last_gfx_stats = {'total': current}
                    self._last_gfx_stats_time = now
                    jank_m = re.search(r'Janky frames:\s*(\d+)\s*\(([\d.]+)%\)', stdout)
                    p99_m = re.search(r'99th percentile:\s*(\d+)ms', stdout)
                    p95_m = re.search(r'95th percentile:\s*(\d+)ms', stdout)
                    return {'fps': min(fps, 120), 'avgFrameTime': round(1000 / fps, 2) if fps > 0 else 0,
                            'maxFrameTime': int(p99_m.group(1)) if p99_m else 0, 'totalFrames': diff,
                            'jankFrames': int(jank_m.group(1)) if jank_m else 0,
                            'jankRate': float(jank_m.group(2)) if jank_m else 0,
                            'percentile95': int(p95_m.group(1)) if p95_m else 0,
                            'percentile99': int(p99_m.group(1)) if p99_m else 0}
            self._last_gfx_stats = {'total': current}
            self._last_gfx_stats_time = now
            return None
        except Exception:
            return None

    async def _collect_fps_dumpsys_window(self):
        try:
            stdout = await self._exec_adb(self._adb('shell "dumpsys window 2>/dev/null"'))
            m = re.search(r'(?:mFrameStats|fps|frame.rate|refresh.rate)[=:]\s*([\d.]+)', stdout, re.IGNORECASE)
            if m:
                fps = float(m.group(1))
                if 0 < fps <= 120:
                    return {'fps': round(fps), 'avgFrameTime': round(1000 / fps, 2),
                            'maxFrameTime': 0, 'totalFrames': 0, 'jankFrames': 0, 'jankRate': 0,
                            'percentile95': 0, 'percentile99': 0}
            return None
        except Exception:
            return None

    async def _collect_fps_sf_full(self):
        try:
            stdout = await self._exec_adb(self._adb('shell "dumpsys SurfaceFlinger 2>/dev/null"'))
            matches = [int(m) for m in re.findall(r'[Pp]resent[Tt]ime[=:]\s*(\d+)', stdout)]
            matches += [int(m) for m in re.findall(r'[Ll]ast[Ff]rame[Tt]ime[=:]\s*(\d+)', stdout)]
            if len(matches) < 2:
                return None
            recent = sorted([t for t in matches if t > 0], reverse=True)
            intervals = []
            for i in range(1, min(len(recent), 10)):
                diff = (recent[i - 1] - recent[i]) / 1_000_000
                if 0 < diff < 100:
                    intervals.append(diff)
            if intervals:
                avg = sum(intervals) / len(intervals)
                fps = round(1000 / avg)
                if 0 < fps <= 120:
                    return {'fps': fps, 'avgFrameTime': round(avg, 2),
                            'maxFrameTime': round(max(intervals), 2), 'totalFrames': 0,
                            'jankFrames': sum(1 for t in intervals if t > 16.67),
                            'jankRate': round(sum(1 for t in intervals if t > 16.67) / len(intervals) * 100, 2),
                            'percentile95': 0, 'percentile99': 0}
            return None
        except Exception:
            return None

    async def _collect_fps_activity(self):
        try:
            stdout = await self._exec_adb(
                self._adb(f'shell "dumpsys activity {self.package_name} 2>/dev/null"')
            )
            m = re.search(r'(?:fps|frame.rate|refresh.rate)[=:]\s*([\d.]+)', stdout, re.IGNORECASE)
            if m:
                fps = float(m.group(1))
                if 0 < fps <= 120:
                    return {'fps': round(fps), 'avgFrameTime': round(1000 / fps, 2),
                            'maxFrameTime': 0, 'totalFrames': 0, 'jankFrames': 0, 'jankRate': 0,
                            'percentile95': 0, 'percentile99': 0}
            fc_m = re.search(r'(?:mFrameCount|frameCount)[=:]\s*(\d+)', stdout, re.IGNORECASE)
            if fc_m:
                frames = int(fc_m.group(1))
                now = int(time.time() * 1000)
                if self._last_activity_frames > 0 and self._last_activity_time > 0:
                    fdiff = frames - self._last_activity_frames
                    tdiff = (now - self._last_activity_time) / 1000
                    if fdiff > 0 and tdiff > 0.1:
                        fps = round(fdiff / tdiff)
                        self._last_activity_frames = frames
                        self._last_activity_time = now
                        if 0 < fps <= 120:
                            return {'fps': fps, 'avgFrameTime': round(1000 / fps, 2),
                                    'maxFrameTime': 0, 'totalFrames': fdiff, 'jankFrames': 0, 'jankRate': 0,
                                    'percentile95': 0, 'percentile99': 0}
                self._last_activity_frames = frames
                self._last_activity_time = now
            return None
        except Exception:
            return None

    async def _collect_fps_gpu_counter(self):
        try:
            gpu_paths = ['/sys/class/kgsl/kgsl-3d0/gputime_busy',
                         '/sys/class/kgsl/kgsl-3d0/gpubusy', '/sys/kernel/gpu/gpu_busy']
            gpu_cycles = 0
            for path in gpu_paths:
                try:
                    out = await self._adb_shell(f'cat {path}')
                    parts = out.strip().split()
                    if len(parts) >= 2:
                        b, t = int(parts[0]), int(parts[1])
                        if t > 0:
                            gpu_cycles = b
                            break
                    elif len(parts) == 1:
                        val = int(parts[0])
                        if val > 0:
                            gpu_cycles = val
                            break
                except Exception:
                    continue
            if gpu_cycles <= 0:
                return None
            now = int(time.time() * 1000)
            if self._last_gpu_frames > 0 and self._last_gpu_frames_time > 0:
                cdiff = gpu_cycles - self._last_gpu_frames
                tdiff = (now - self._last_gpu_frames_time) / 1000
                if cdiff > 0 and tdiff > 0.1:
                    fps = round((cdiff / tdiff) * 0.001)
                    self._last_gpu_frames = gpu_cycles
                    self._last_gpu_frames_time = now
                    if 0 < fps <= 120:
                        return {'fps': fps, 'avgFrameTime': round(1000 / fps, 2),
                                'maxFrameTime': 0, 'totalFrames': 0, 'jankFrames': 0, 'jankRate': 0,
                                'percentile95': 0, 'percentile99': 0}
            self._last_gpu_frames = gpu_cycles
            self._last_gpu_frames_time = now
            return None
        except Exception:
            return None

    @staticmethod
    def _calc_fps_metrics(frame_times: list) -> dict:
        total = len(frame_times)
        jank = sum(1 for t in frame_times if t > 16.67)
        avg = sum(frame_times) / total
        avg_fps = round(1000 / avg)
        return {'fps': min(avg_fps, 120), 'avgFrameTime': round(avg, 2),
                'maxFrameTime': round(max(frame_times), 2), 'totalFrames': total,
                'jankFrames': jank, 'jankRate': round(jank / total * 100, 2),
                'percentile95': FpsCollectorMixin._calc_percentile(frame_times, 95),
                'percentile99': FpsCollectorMixin._calc_percentile(frame_times, 99)}

    @staticmethod
    def _calc_percentile(arr: list, p: int) -> float:
        if not arr:
            return 0
        sorted_arr = sorted(arr)
        idx = max(0, math.ceil(p / 100 * len(sorted_arr)) - 1)
        return round(sorted_arr[idx], 2)
