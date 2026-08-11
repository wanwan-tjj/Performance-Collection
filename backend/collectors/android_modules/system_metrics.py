import re
import time


class SystemMetricsCollectorMixin:
    # ========== CPU ==========

    async def _collect_cpu(self) -> dict:
        try:
            cpu_usage = 0.0

            # 优先使用 top 命令（更快）
            try:
                stdout = await self._exec_adb(
                    self._adb('shell "top -n 1 -d 0.3 -b 2>/dev/null"'),
                    timeout=4.0
                )
                for line in stdout.split('\n'):
                    if self.package_name in line:
                        tokens = line.strip().split()
                        # top 进程行中 TIME+ 列（含冒号，如 62:19.73）为 ARGS 前最后一列，
                        # %CPU 位于其前两列；直接取第一个浮点会误命中 PR 列
                        time_idx = next((i for i, t in enumerate(tokens) if ':' in t), None)
                        if time_idx is not None and time_idx >= 2:
                            try:
                                val = float(tokens[time_idx - 2].replace('%', ''))
                                if 0 < val <= 1600:  # 允许多核累计（最多 16 核 × 100%）
                                    cpu_usage = val
                            except (ValueError, IndexError):
                                continue
                        if cpu_usage > 0:
                            break
            except Exception:
                pass

            # Fallback: dumpsys cpuinfo
            if cpu_usage == 0:
                stdout = await self._exec_adb(
                    self._adb(f'shell dumpsys cpuinfo {self.package_name}'),
                    timeout=4.0
                )
                lines = stdout.split('\n')
                for line in lines:
                    if self.package_name in line:
                        m = re.search(r'([\d.]+)%', line)
                        if m:
                            val = float(m.group(1))
                            if val > cpu_usage:
                                cpu_usage = val

            cores = await self._get_system_core_usage()
            core_count = len(cores) or 1
            app_cpu = round(cpu_usage / core_count, 2)
            cores_with_usage = [c for c in cores if c['usage'] > 0]
            system_cpu = round(sum(c['usage'] for c in cores_with_usage) / len(cores_with_usage), 2) if cores_with_usage else 0
            return {'app': app_cpu, 'system': system_cpu, 'total': app_cpu,
                    'rawTotal': cpu_usage, 'coreCount': core_count, 'cores': cores}
        except Exception:
            return {'app': 0, 'system': 0, 'total': 0, 'rawTotal': 0, 'coreCount': 0, 'cores': []}

    async def _get_system_core_usage(self) -> list:
        """读取 /proc/stat 并计算增量 CPU 使用率（实时值而非开机累积值）"""
        try:
            stdout = await self._adb_shell('cat /proc/stat')
            lines = [l for l in stdout.split('\n') if l.startswith('cpu')]
            current_stats = {}
            for i, line in enumerate(lines[:8]):
                parts = line.strip().split()
                if len(parts) >= 5:
                    user = int(parts[1]) if parts[1].isdigit() else 0
                    nice = int(parts[2]) if parts[2].isdigit() else 0
                    system = int(parts[3]) if parts[3].isdigit() else 0
                    idle = int(parts[4]) if parts[4].isdigit() else 0
                    current_stats[i] = {'user': user, 'nice': nice, 'system': system, 'idle': idle}

            cores = []
            if self._prev_cpu_stats and len(self._prev_cpu_stats) == len(current_stats):
                for i in range(len(current_stats)):
                    prev = self._prev_cpu_stats[i]
                    curr = current_stats[i]
                    prev_total = prev['user'] + prev['nice'] + prev['system'] + prev['idle']
                    curr_total = curr['user'] + curr['nice'] + curr['system'] + curr['idle']
                    prev_active = prev['user'] + prev['nice'] + prev['system']
                    curr_active = curr['user'] + curr['nice'] + curr['system']
                    total_diff = curr_total - prev_total
                    active_diff = curr_active - prev_active
                    usage = round(active_diff / total_diff * 100, 2) if total_diff > 0 else 0
                    cores.append({'core': i, 'usage': usage, 'freq': 0})
            else:
                # 首次采集：用累积值近似（后续采集会使用增量）
                for i, curr in current_stats.items():
                    total = curr['user'] + curr['nice'] + curr['system'] + curr['idle']
                    active = curr['user'] + curr['nice'] + curr['system']
                    usage = round(active / total * 100, 2) if total > 0 else 0
                    cores.append({'core': i, 'usage': usage, 'freq': 0})

            self._prev_cpu_stats = current_stats
            return cores
        except Exception:
            return []

    # ========== GPU ==========

    async def _collect_gpu(self) -> dict:
        results = {'usage': 0, 'freq': 0, 'vendor': ''}

        # 合并所有 sysfs GPU 路径读取为单次 ADB 命令
        gpu_cmd = (
            'for f in /sys/class/kgsl/kgsl-3d0/gpubusy '
            '/sys/class/kgsl/kgsl-3d0/gpu_busy_percentage '
            '/sys/class/kgsl/kgsl-3d0/gpuclk '
            '/sys/class/kgsl/kgsl-3d0/max_gpuclk '
            '/sys/class/misc/mali0/device/utilization '
            '/sys/class/misc/mali0/device/core_utilization '
            '/sys/kernel/gpu/gpu_utilization '
            '/sys/kernel/gpu/gpu_busy; '
            'do echo "GPU_FILE: $f|$(cat $f 2>/dev/null)"; done; '
            'for d in /sys/class/devfreq/*/load; '
            'do echo "DEVFREQ: $d|$(cat $d 2>/dev/null)"; done'
        )
        gpu_out = await self._adb_shell_no_error(gpu_cmd, timeout=4.0)

        # 解析合并输出
        gpu_data = {}
        devfreq_data = {}
        for line in gpu_out.split('\n'):
            line = line.strip()
            if line.startswith('GPU_FILE:'):
                parts = line[9:].split('|', 1)
                if len(parts) == 2:
                    gpu_data[parts[0].strip()] = parts[1].strip()
            elif line.startswith('DEVFREQ:'):
                parts = line[10:].split('|', 1)
                if len(parts) == 2:
                    devfreq_data[parts[0].strip()] = parts[1].strip()

        # 解析 Adreno (kgsl) 数据
        adreno_busy = gpu_data.get('/sys/class/kgsl/kgsl-3d0/gpubusy', '')
        adreno_pct = gpu_data.get('/sys/class/kgsl/kgsl-3d0/gpu_busy_percentage', '')
        adreno_clk = gpu_data.get('/sys/class/kgsl/kgsl-3d0/gpuclk', '')
        adreno_maxclk = gpu_data.get('/sys/class/kgsl/kgsl-3d0/max_gpuclk', '')

        if adreno_busy:
            parts = adreno_busy.split()
            if len(parts) >= 2:
                b, t = int(parts[0]), int(parts[1])
                if t > 0:
                    # gpubusy 为开机累计计数器，使用两次采样的增量计算实时使用率
                    now = time.time()
                    if self._last_gpu_total > 0 and self._last_gpu_time > 0:
                        d_b = b - self._last_gpu_busy
                        d_t = t - self._last_gpu_total
                        if d_t > 0 and 0 <= d_b <= d_t:
                            results['usage'] = round(d_b / d_t * 100, 2)
                            results['vendor'] = 'Qualcomm Adreno'
                            results['_gpuMethod'] = 'sysfs'
                    self._last_gpu_busy = b
                    self._last_gpu_total = t
                    self._last_gpu_time = now
                    if not results.get('_gpuMethod'):
                        # 首次采样无基线，用累计值近似
                        results['usage'] = round(b / t * 100, 2)
                        results['vendor'] = 'Qualcomm Adreno'
                        results['_gpuMethod'] = 'sysfs'
            elif adreno_busy.strip().isdigit():
                val = int(adreno_busy.strip())
                if 0 <= val <= 100:
                    results['usage'] = val
                    results['vendor'] = 'Qualcomm Adreno'
                    results['_gpuMethod'] = 'sysfs'

        if not results.get('_gpuMethod') and adreno_pct:
            val = int(adreno_pct.strip()) if adreno_pct.strip().isdigit() else -1
            if 0 <= val <= 100:
                results['usage'] = val
                results['vendor'] = 'Qualcomm Adreno'
                results['_gpuMethod'] = 'sysfs'

        if adreno_clk and results['freq'] == 0:
            val = int(adreno_clk.strip()) if adreno_clk.strip().isdigit() else 0
            if val > 0:
                results['freq'] = val / 1_000_000
                results['vendor'] = results['vendor'] or 'Qualcomm Adreno'

        if adreno_maxclk and results['freq'] == 0:
            val = int(adreno_maxclk.strip()) if adreno_maxclk.strip().isdigit() else 0
            if val > 0:
                results['freq'] = val / 1_000_000
                results['vendor'] = results['vendor'] or 'Qualcomm Adreno'

        # 解析 Mali 数据
        mali_util = gpu_data.get('/sys/class/misc/mali0/device/utilization', '')
        mali_core = gpu_data.get('/sys/class/misc/mali0/device/core_utilization', '')
        gpu_util = gpu_data.get('/sys/kernel/gpu/gpu_utilization', '')
        gpu_busy = gpu_data.get('/sys/kernel/gpu/gpu_busy', '')

        if not results.get('_gpuMethod'):
            for val_str in [mali_util, mali_core, gpu_util, gpu_busy]:
                if val_str and val_str.strip().isdigit():
                    val = int(val_str.strip())
                    if 0 <= val <= 100:
                        results['usage'] = val
                        results['vendor'] = results['vendor'] or 'ARM Mali'
                        results['_gpuMethod'] = 'sysfs'
                        break

        # 解析 devfreq 数据
        if not results.get('_gpuMethod'):
            gpu_keywords = ['gpu', 'mali', 'kgsl', 'gc', 'gpufreq', 'g3d',
                            'mtk', 'dvfsrc', 'ff300000', 'e82c0000', '11800000',
                            '13000000', 'soc:qcom']
            for dev_path, load_val in devfreq_data.items():
                dev_name = dev_path.split('/')[-2] if '/load' in dev_path else ''
                if any(k in dev_name.lower() for k in gpu_keywords) and load_val.strip():
                    parts = load_val.strip().split('@')
                    load = int(parts[0]) if parts[0].isdigit() else -1
                    if 0 <= load <= 100:
                        results['usage'] = load
                        results['vendor'] = results['vendor'] or 'GPU'
                        results['_gpuMethod'] = 'sysfs'
                        break

        # Fallback: gfxinfo
        if not results.get('_gpuMethod'):
            try:
                stdout = await self._exec_adb(
                    self._adb(f'shell "dumpsys gfxinfo {self.package_name} 2>/dev/null"'),
                    timeout=4.0
                )
                m = re.search(r'GPU utilization:\s*([\d.]+)%', stdout)
                if m:
                    results['usage'] = float(m.group(1))
                    results['vendor'] = results['vendor'] or 'GPU'
                    results['_gpuMethod'] = 'gfxinfo'
            except Exception:
                pass

        # Fallback: SurfaceFlinger
        if not results.get('_gpuMethod'):
            sf_gpu = await self._collect_gpu_sf()
            if sf_gpu > 0:
                results['usage'] = sf_gpu
                results['vendor'] = results['vendor'] or 'GPU'
                results['_gpuMethod'] = 'surfaceflinger'

        # Fallback: 估算
        if not results.get('_gpuMethod'):
            est = self._estimate_gpu_from_frame_time()
            if est > 0:
                results['usage'] = est
                results['vendor'] = results['vendor'] or 'GPU'
                results['_gpuMethod'] = 'estimated'
        return results

    async def _collect_gpu_sf(self) -> float:
        try:
            stdout = await self._exec_adb(
                self._adb('shell "dumpsys SurfaceFlinger 2>/dev/null"'),
                timeout=2.0
            )
            m = re.search(r'GPU\s*(?:load|usage|utilization)[=:]\s*([\d.]+)\s*%', stdout, re.IGNORECASE)
            if m:
                val = float(m.group(1))
                if 0 <= val <= 100:
                    return val
            m = re.search(r'GPU\s+composition\s*(?:time)?[=:]\s*([\d.]+)\s*ms?', stdout, re.IGNORECASE)
            if m:
                val = float(m.group(1))
                if val > 0:
                    return round(min(100, (val / 16.67) * 100), 2)
            return 0
        except Exception:
            return 0

    def _estimate_gpu_from_frame_time(self) -> float:
        if self._last_frame_time_for_gpu <= 0:
            return 0
        return min(100, round((max(0, self._last_frame_time_for_gpu - 16.67) / 16.67) * 100))

    async def _find_gpu_devfreq_load(self) -> int:
        """已废弃，GPU devfreq 扫描已合并到 _collect_gpu 中"""
        return 0

    # ========== Memory ==========

    async def _collect_memory(self) -> dict:
        try:
            # 合并两个命令为一次 ADB 调用
            combined_cmd = (
                f'dumpsys meminfo {self.package_name} 2>/dev/null; '
                "echo '===MEMMARKER==='; "
                'cat /proc/meminfo 2>/dev/null'
            )
            stdout = await self._exec_adb(self._adb(f'shell "{combined_cmd}"'), timeout=3.0)

            # 分割两个输出
            parts = stdout.split('===MEMMARKER===')
            meminfo_out = parts[0] if len(parts) > 0 else ''
            meminfo_raw = parts[1] if len(parts) > 1 else ''

            pss_m = re.search(r'TOTAL PSS:\s*(\d+)', meminfo_out)
            rss_m = re.search(r'TOTAL RSS:\s*(\d+)', meminfo_out)
            native_m = re.search(r'Native Heap:\s*(\d+)', meminfo_out)
            dalvik_m = re.search(r'Dalvik Heap:\s*(\d+)', meminfo_out)

            pss_mb = round(int(pss_m.group(1)) / 1024, 2) if pss_m else 0
            rss_mb = round(int(rss_m.group(1)) / 1024, 2) if rss_m else 0
            native_mb = round(int(native_m.group(1)) / 1024, 2) if native_m else 0
            dalvik_mb = round(int(dalvik_m.group(1)) / 1024, 2) if dalvik_m else 0

            total_m = re.search(r'MemTotal:\s*(\d+)', meminfo_raw)
            avail_m = re.search(r'MemAvailable:\s*(\d+)', meminfo_raw)
            total_mem = round(int(total_m.group(1)) / 1024) if total_m else 0
            avail_mem = round(int(avail_m.group(1)) / 1024) if avail_m else 0

            return {'pss': pss_mb, 'rss': rss_mb, 'nativeHeap': native_mb, 'dalvikHeap': dalvik_mb,
                    'systemTotal': total_mem, 'systemAvail': avail_mem,
                    'systemUsage': round((total_mem - avail_mem) / total_mem * 100, 2) if total_mem > 0 else 0}
        except Exception:
            return {'pss': 0, 'rss': 0, 'nativeHeap': 0, 'dalvikHeap': 0,
                    'systemTotal': 0, 'systemAvail': 0, 'systemUsage': 0}

    # ========== Temperature ==========

    async def _collect_temperature(self) -> dict:
        results = {'cpu': 0, 'gpu': 0, 'battery': 0, 'thermalZones': []}

        # 合并 thermal zone 读取为单次 ADB 命令（限时扫描，超时由电池温度兜底）
        try:
            thermal_cmd = (
                'for f in /sys/class/thermal/thermal_zone*/type; '
                'do echo "TTYPE: ${f%/type}=$(cat $f 2>/dev/null)"; done; '
                'for f in /sys/class/thermal/thermal_zone*/temp; '
                'do echo "TTEMP: ${f%/temp}=$(cat $f 2>/dev/null)"; done'
            )
            thermal_out = await self._adb_shell_no_error(thermal_cmd, timeout=1.0)

            # 解析类型和温度
            zone_types = {}  # zone_index -> type_name
            zone_temps = {}  # zone_index -> temp_value
            for line in thermal_out.split('\n'):
                line = line.strip()
                if line.startswith('TTYPE:'):
                    m = re.match(r'TTYPE:\s*/sys/class/thermal/thermal_zone(\d+)=\s*(.+)', line)
                    if m:
                        zone_types[int(m.group(1))] = m.group(2).strip().lower()
                elif line.startswith('TTEMP:'):
                    m = re.match(r'TTEMP:\s*/sys/class/thermal/thermal_zone(\d+)=\s*(\d+)', line)
                    if m:
                        zone_temps[int(m.group(1))] = int(m.group(2))

            # 按类型匹配温度
            cpu_types = ['cpu', 'tsens', 'soc', 'ddr', 'xo_therm', 'quiet_therm']
            gpu_types = ['gpu', 'graphics', 'mali', 'kgsl', 'adreno']
            cpu_temps = []
            gpu_temps = []
            zones = []

            for idx, temp_raw in zone_temps.items():
                temp_c = round(temp_raw / 1000, 2)
                if 0 < temp_c < 150:
                    type_name = zone_types.get(idx, f'zone_{idx}')
                    zones.append({'zone': idx, 'temp': temp_c, 'type': type_name})
                    if any(t in type_name for t in cpu_types):
                        cpu_temps.append(temp_c)
                    if any(t in type_name for t in gpu_types):
                        gpu_temps.append(temp_c)

            results['thermalZones'] = zones
            if cpu_temps:
                results['cpu'] = round(max(cpu_temps), 2)
            if gpu_temps:
                results['gpu'] = round(max(gpu_temps), 2)

            # Fallback: 如果没有类型匹配，取所有有效温度的最大值
            if results['cpu'] == 0 and zones:
                valid = [z['temp'] for z in zones if 0 < z['temp'] < 150]
                if valid:
                    results['cpu'] = round(max(valid), 2)
        except Exception:
            pass

        return results

    async def _read_thermal_zone_by_type(self, types: list) -> float:
        """已废弃，thermal zone 读取已合并到 _collect_temperature 中"""
        return 0

    # ========== Battery ==========

    async def _collect_battery(self) -> dict:
        try:
            stdout = await self._exec_adb(self._adb('shell dumpsys battery'))
            level_m = re.search(r'level:\s*(\d+)', stdout)
            voltage_m = re.search(r'voltage:\s*(\d+)', stdout)
            current_m = re.search(r'current\s+now:\s*(-?\d+)', stdout)
            status_m = re.search(r'status:\s*(\d+)', stdout)
            temp_m = re.search(r'temperature:\s*(\d+)', stdout)
            current = 0.0
            if current_m:
                current = int(current_m.group(1)) / 1000
            # 使用英文标签避免编码问题，前端自行翻译
            status_map = {1: 'Unknown', 2: 'Charging', 3: 'Discharging', 4: 'Not Charging', 5: 'Full'}
            status = status_map.get(int(status_m.group(1)), 'Unknown') if status_m else 'Unknown'
            voltage = int(voltage_m.group(1)) / 1000 if voltage_m else 0
            battery_temp = float(temp_m.group(1)) / 10 if temp_m else 0
            return {'level': int(level_m.group(1)) if level_m else 0, 'voltage': voltage,
                    'current': current, 'power': round(abs(current) * voltage, 2), 'status': status,
                    'temperature': battery_temp}
        except Exception:
            return {'level': 0, 'voltage': 0, 'current': 0, 'power': 0, 'status': 'Unknown', 'temperature': 0}

    # ========== Network ==========

    async def _collect_network(self) -> dict:
        try:
            # 优先使用 8.8.8.8（国内兼容性更好），失败则回退到 114.114.114.114
            targets = ['8.8.8.8', '114.114.114.114']
            for target in targets:
                try:
                    stdout = await self._exec_adb(
                        self._adb(f'shell ping -c 1 -W 1 {target}'),
                        timeout=3.0
                    )
                    time_m = re.search(r'time=([\d.]+)\s*ms', stdout)
                    loss_m = re.search(r'(\d+)% packet loss', stdout)
                    loss = int(loss_m.group(1)) if loss_m else 0
                    net_type = await self._get_network_type()
                    if time_m:
                        return {'latency': round(float(time_m.group(1)), 2),
                                'packetLoss': loss, 'networkType': net_type}
                    return {'latency': -1, 'packetLoss': loss, 'networkType': net_type}
                except Exception:
                    continue
            net_type = await self._get_network_type()
            return {'latency': -1, 'packetLoss': 100, 'networkType': net_type}
        except Exception:
            return {'latency': -1, 'packetLoss': 100, 'networkType': 'Unknown'}

    async def _get_network_type(self) -> str:
        try:
            stdout = await self._exec_adb(
                self._adb('shell "dumpsys connectivity 2>/dev/null | grep NetworkAgentInfo"'),
                timeout=3.0
            )
            if 'WIFI' in stdout:
                return 'WiFi'
            if 'MOBILE' in stdout:
                return 'Mobile'
            if 'ETHERNET' in stdout:
                return 'Ethernet'
            return 'Unknown'
        except Exception:
            return 'Unknown'
