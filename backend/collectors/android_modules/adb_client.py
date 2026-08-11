import asyncio
import shlex


class AdbClient:
    def __init__(self, device_id='', max_concurrency=4):
        self.device_id = device_id
        self._semaphore = asyncio.Semaphore(max_concurrency)
        self.command_count = 0
        self.active_commands = 0
        self.peak_concurrency = 0

    def set_device(self, device_id):
        self.device_id = device_id or ''

    async def run(self, *args, timeout=8.0):
        argv = ['adb']
        if self.device_id:
            argv.extend(['-s', self.device_id])
        argv.extend(args)
        async with self._semaphore:
            self.command_count += 1
            self.active_commands += 1
            self.peak_concurrency = max(self.peak_concurrency, self.active_commands)
            try:
                proc = await asyncio.create_subprocess_exec(
                    *argv,
                    stdout=asyncio.subprocess.PIPE,
                    stderr=asyncio.subprocess.PIPE,
                )
                try:
                    stdout, stderr = await asyncio.wait_for(proc.communicate(), timeout=timeout)
                except asyncio.TimeoutError as exc:
                    proc.kill()
                    await proc.wait()
                    raise RuntimeError(f'ADB command timed out after {timeout}s') from exc
                stderr_text = stderr.decode('utf-8', errors='replace').strip() if stderr else ''
                if proc.returncode != 0:
                    raise RuntimeError(f'ADB command failed (exit={proc.returncode}): {stderr_text or "unknown error"}')
                return stdout.decode('utf-8', errors='replace').strip()
            finally:
                self.active_commands -= 1

    async def shell(self, script, timeout=3.0):
        return await self.run('shell', script, timeout=timeout)

    async def execute_legacy(self, command, timeout=8.0):
        argv = shlex.split(command, posix=True)
        if not argv or argv[0].lower() != 'adb':
            raise ValueError('Only adb commands are supported')
        index = 1
        device_id = self.device_id
        if len(argv) > 2 and argv[1] == '-s':
            device_id = argv[2]
            index = 3
        saved = self.device_id
        self.device_id = device_id
        try:
            return await self.run(*argv[index:], timeout=timeout)
        finally:
            self.device_id = saved
