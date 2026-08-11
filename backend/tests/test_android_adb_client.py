import asyncio

import pytest

from collectors.android_modules.adb_client import AdbClient


class FakeProcess:
    returncode = 0

    async def communicate(self):
        await asyncio.sleep(0.01)
        return b'ok', b''

    def kill(self):
        return None

    async def wait(self):
        return None


@pytest.mark.asyncio
async def test_adb_client_limits_peak_concurrency_to_four(monkeypatch):
    async def create_process(*args, **kwargs):
        return FakeProcess()

    monkeypatch.setattr(asyncio, 'create_subprocess_exec', create_process)
    client = AdbClient(max_concurrency=4)
    results = await asyncio.gather(*(client.run('version') for _ in range(12)))

    assert results == ['ok'] * 12
    assert client.peak_concurrency == 4
    assert client.command_count == 12


@pytest.mark.asyncio
async def test_adb_client_builds_argv_without_shell(monkeypatch):
    calls = []

    async def create_process(*args, **kwargs):
        calls.append(args)
        return FakeProcess()

    monkeypatch.setattr(asyncio, 'create_subprocess_exec', create_process)
    client = AdbClient(device_id='device-2')
    await client.shell('dumpsys battery')

    assert calls == [('adb', '-s', 'device-2', 'shell', 'dumpsys battery')]
