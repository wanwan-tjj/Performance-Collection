import ipaddress
import re
from typing import Literal, Optional

from pydantic import BaseModel, Field, field_validator, model_validator


_IDENTIFIER_PATTERN = re.compile(r'^[A-Za-z0-9._:-]+$')


class ConnectRequest(BaseModel):
    ip: ipaddress.IPv4Address | ipaddress.IPv6Address
    port: int = Field(default=5555, ge=1, le=65535)


class SelectDeviceRequest(BaseModel):
    deviceId: str = Field(min_length=1, max_length=255)

    @field_validator('deviceId')
    @classmethod
    def validate_device_id(cls, value):
        value = value.strip()
        if not _IDENTIFIER_PATTERN.fullmatch(value):
            raise ValueError('Invalid device identifier')
        return value


class CollectStartRequest(BaseModel):
    packageName: str = Field(min_length=1, max_length=255)
    platform: Literal['android', 'ios'] = 'android'
    deviceId: Optional[str] = Field(default=None, min_length=1, max_length=255)
    intervalMs: int = Field(default=1000, ge=500, le=10000)
    durationMs: int = Field(default=0, ge=0, le=86400000)
    record: bool = True

    @field_validator('packageName')
    @classmethod
    def validate_package_name(cls, value):
        value = value.strip()
        if not _IDENTIFIER_PATTERN.fullmatch(value):
            raise ValueError('Invalid package identifier')
        return value

    @field_validator('deviceId')
    @classmethod
    def validate_device_id(cls, value):
        if value is None:
            return None
        return SelectDeviceRequest(deviceId=value).deviceId

    @model_validator(mode='after')
    def validate_duration(self):
        if 0 < self.durationMs < 1000:
            raise ValueError('durationMs must be 0 or at least 1000')
        return self
