import pytest
from pydantic import ValidationError

from api.models import CollectStartRequest, ConnectRequest, SelectDeviceRequest


@pytest.mark.parametrize('platform', ['windows', '', 'ANDROID'])
def test_collect_request_rejects_invalid_platform(platform):
    with pytest.raises(ValidationError):
        CollectStartRequest(packageName='com.example.game', platform=platform)


@pytest.mark.parametrize('value', ['', 'a;rm -rf', 'bad\nvalue'])
def test_identifiers_reject_empty_or_control_characters(value):
    with pytest.raises(ValidationError):
        CollectStartRequest(packageName=value)
    with pytest.raises(ValidationError):
        SelectDeviceRequest(deviceId=value)


@pytest.mark.parametrize('interval', [499, 10001])
def test_collect_request_rejects_interval_outside_bounds(interval):
    with pytest.raises(ValidationError):
        CollectStartRequest(packageName='com.example.game', intervalMs=interval)


@pytest.mark.parametrize('duration', [1, 999, 86400001])
def test_collect_request_rejects_invalid_duration(duration):
    with pytest.raises(ValidationError):
        CollectStartRequest(packageName='com.example.game', durationMs=duration)


def test_connect_request_validates_ip_and_port():
    request = ConnectRequest(ip='192.168.1.8', port=5555)
    assert str(request.ip) == '192.168.1.8'
    with pytest.raises(ValidationError):
        ConnectRequest(ip='host; reboot', port=70000)
