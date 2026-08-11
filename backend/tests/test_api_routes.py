import httpx
import pytest

import main
from services.collection_service import CollectionConflictError


class FakeService:
    def __init__(self):
        self.start_calls = []
        self.stop_calls = 0

    async def start(self, *args):
        self.start_calls.append(args)
        if len(self.start_calls) > 1:
            raise CollectionConflictError('busy')
        return {'state': 'collecting', 'sessionId': 'session-1'}

    async def stop(self):
        self.stop_calls += 1
        return {'state': 'idle', 'isCollecting': False}

    def get_status(self):
        return {'state': 'idle', 'isCollecting': False, 'sessionId': None}


@pytest.mark.asyncio
async def test_collection_routes_use_service_and_map_conflict(monkeypatch):
    service = FakeService()
    monkeypatch.setattr(main, 'collection_service', service)
    transport = httpx.ASGITransport(app=main.app)
    async with httpx.AsyncClient(transport=transport, base_url='http://test') as client:
        first = await client.post('/api/collect/start', json={'packageName': 'com.example.game'})
        second = await client.post('/api/collect/start', json={'packageName': 'com.example.game'})
        stopped = await client.post('/api/collect/stop')
        status = await client.get('/api/collect/status')

    assert first.status_code == 200
    assert second.status_code == 409
    assert stopped.json()['state'] == 'idle'
    assert status.json() == {'state': 'idle', 'isCollecting': False, 'sessionId': None}
    assert service.start_calls[0] == ('com.example.game', 'android', None, 1000, 0, True)


class FakeDeviceCollector:
    def __init__(self, status, devices, device_info):
        self.status = status
        self.devices = devices
        self.device_info = device_info
        self.selected = None

    async def check_available(self):
        return self.status

    async def list_devices(self):
        return self.devices

    async def get_device_info(self):
        return self.device_info

    def set_device(self, device_id):
        self.selected = device_id


@pytest.mark.asyncio
async def test_device_routes_for_android_and_ios(monkeypatch):
    android = FakeDeviceCollector(
        {'available': True, 'version': '35.0.1'},
        [{'id': 'emulator-5554', 'status': 'device', 'isWireless': False}],
        {'brand': 'Google', 'model': 'Pixel 8', 'androidVersion': '14', 'sdkVersion': '34'},
    )
    ios = FakeDeviceCollector(
        {'available': True, 'version': '0.12.0'},
        [{'id': 'udid-1', 'status': 'connected', 'connType': 'usb'}],
        {'name': 'iPhone 15', 'iosVersion': '17.4', 'productType': 'iPhone15,2'},
    )
    monkeypatch.setattr(main, 'android_collector', android)
    monkeypatch.setattr(main, 'ios_collector', ios)
    transport = httpx.ASGITransport(app=main.app)
    async with httpx.AsyncClient(transport=transport, base_url='http://test') as client:
        adb_status = await client.get('/api/adb/status')
        adb_devices = await client.get('/api/adb/devices')
        adb_select = await client.post('/api/adb/select-device', json={'deviceId': 'emulator-5554'})
        ios_status = await client.get('/api/ios/status')
        ios_devices = await client.get('/api/ios/devices')
        ios_select = await client.post('/api/ios/select-device', json={'deviceId': 'udid-1'})

    assert adb_status.json() == {'available': True, 'version': '35.0.1'}
    assert adb_devices.json()['devices'][0]['id'] == 'emulator-5554'
    assert adb_devices.json()['deviceInfo']['model'] == 'Pixel 8'
    assert adb_select.json() == {'success': True, 'deviceId': 'emulator-5554'}
    assert android.selected == 'emulator-5554'

    assert ios_status.json() == {'available': True, 'version': '0.12.0'}
    assert ios_devices.json()['devices'][0]['id'] == 'udid-1'
    assert ios_devices.json()['deviceInfo']['iosVersion'] == '17.4'
    assert ios_select.json() == {'success': True, 'deviceId': 'udid-1'}
    assert ios.selected == 'udid-1'
