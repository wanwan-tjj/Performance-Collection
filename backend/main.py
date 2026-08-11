"""GAMESCOPE Backend - FastAPI + Socket.IO server."""

import logging
import os
import sys

import socketio
import uvicorn
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response
from fastapi.staticfiles import StaticFiles

# Add parent to path for imports
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from api.models import CollectStartRequest, ConnectRequest, SelectDeviceRequest
from collectors.android import AndroidCollector
from collectors.ios import IOSCollector
from services.collection_service import CollectionConflictError, CollectionService, DeviceUnavailableError
from utils.report_generator import ReportGenerator

# ============ Config ============
PORT = int(os.environ.get('PORT', 3001))
LOG_DIR = os.path.join(os.path.dirname(__file__), 'logs')
os.makedirs(LOG_DIR, exist_ok=True)

# ============ Logging ============
# StreamHandler 在 Windows + uvicorn 下会触发 OSError: Bad file descriptor
# 仅在交互式终端（非 uvicorn 重定向）时启用
_handlers = [logging.FileHandler(os.path.join(LOG_DIR, 'server.log'), encoding='utf-8')]
if sys.stdout and hasattr(sys.stdout, 'isatty') and sys.stdout.isatty():
    _handlers.insert(0, logging.StreamHandler())

logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s [%(levelname)s] %(message)s',
    handlers=_handlers,
)
logger = logging.getLogger('gamescope')

# ============ FastAPI App ============
app = FastAPI(title='GAMESCOPE API', version='2.0.0')

app.add_middleware(
    CORSMiddleware,
    allow_origins=['*'],
    allow_methods=['*'],
    allow_headers=['*'],
)

# ============ Socket.IO ============
sio = socketio.AsyncServer(
    async_mode='asgi',
    cors_allowed_origins='*',
    max_http_buffer_size=50 * 1024 * 1024,
)
socket_app = socketio.ASGIApp(sio, other_asgi_app=app)

# ============ Collectors & Report Generator ============
android_collector = AndroidCollector()
ios_collector = IOSCollector()
report_gen = ReportGenerator()
collection_service = CollectionService(
    {'android': android_collector, 'ios': ios_collector},
    report_gen,
    emit=sio.emit,
)


# ============ Startup ============

@app.on_event('startup')
async def startup():
    logger.info('Backend service starting...')
    logger.info(f'HTTP: http://localhost:{PORT}')
    logger.info(f'WebSocket: ws://localhost:{PORT}')
    logger.info(f'Log directory: {LOG_DIR}')

    # Check ADB availability
    adb_status = await android_collector.check_available()
    if adb_status.get('available'):
        logger.info(f'ADB available: {adb_status.get("version", "unknown")}')
    else:
        logger.warning(f'ADB not available: {adb_status.get("error", "unknown")}')

    # Check tidevice availability
    ios_status = await ios_collector.check_available()
    if ios_status.get('available'):
        logger.info(f'tidevice available: {ios_status.get("version", "unknown")}')
    else:
        logger.info(f'tidevice not available: {ios_status.get("error", "unknown")} (iOS collection disabled)')


# ============ ADB Routes ============

@app.get('/api/adb/status')
async def adb_status():
    return await android_collector.check_available()


@app.get('/api/adb/devices')
async def adb_devices():
    devices = await android_collector.list_devices()
    info = None
    if devices:
        info = await android_collector.get_device_info()
    return {'devices': devices, 'deviceInfo': info}


@app.post('/api/adb/connect')
async def adb_connect(req: ConnectRequest):
    if not req.ip:
        raise HTTPException(status_code=400, detail='Please provide device IP address')
    result = await android_collector.connect_wireless(str(req.ip), req.port)
    if result.get('success'):
        info = await android_collector.get_device_info()
        result['deviceInfo'] = info
    return result


@app.post('/api/adb/disconnect')
async def adb_disconnect(req: ConnectRequest):
    return await android_collector.disconnect_wireless(str(req.ip), req.port)


@app.post('/api/adb/restart-server')
async def adb_restart_server():
    try:
        return await android_collector.restart_adb_server()
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@app.post('/api/adb/select-device')
async def adb_select_device(req: SelectDeviceRequest):
    android_collector.set_device(req.deviceId)
    return {'success': True, 'deviceId': req.deviceId}


# ============ iOS Routes ============

@app.get('/api/ios/status')
async def ios_status():
    return await ios_collector.check_available()


@app.get('/api/ios/devices')
async def ios_devices():
    devices = await ios_collector.list_devices()
    info = None
    if devices:
        info = await ios_collector.get_device_info()
    return {'devices': devices, 'deviceInfo': info}


@app.post('/api/ios/select-device')
async def ios_select_device(req: SelectDeviceRequest):
    ios_collector.set_device(req.deviceId)
    return {'success': True, 'deviceId': req.deviceId}


# ============ Collection Routes ============

@app.post('/api/collect/start')
async def collect_start(req: CollectStartRequest):
    try:
        return await collection_service.start(
            req.packageName,
            req.platform,
            req.deviceId,
            req.intervalMs,
            req.durationMs,
            req.record,
        )
    except CollectionConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except DeviceUnavailableError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@app.post('/api/collect/stop')
async def collect_stop():
    return await collection_service.stop()


@app.get('/api/collect/status')
async def collect_status():
    return collection_service.get_status()


# ============ Session Routes ============

@app.get('/api/sessions')
async def list_sessions():
    return report_gen.get_all_sessions()


@app.get('/api/sessions/{session_id}/summary')
async def session_summary(session_id: str):
    summary = report_gen.get_session_summary(session_id)
    if not summary:
        raise HTTPException(status_code=404, detail='Session not found')
    return summary


@app.get('/api/sessions/{session_id}/data')
async def session_data(session_id: str):
    return report_gen.get_session_data(session_id)


@app.get('/api/sessions/{session_id}/export/excel')
async def export_excel(session_id: str):
    try:
        buffer = report_gen.generate_excel(session_id)
        return Response(
            content=buffer,
            media_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            headers={
                'Content-Disposition': f'attachment; filename=performance-report-{session_id}.xlsx',
            },
        )
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@app.get('/api/sessions/{session_id}/export/pdf')
async def export_pdf(session_id: str):
    try:
        buffer = report_gen.generate_pdf(session_id)
        return Response(
            content=buffer,
            media_type='application/pdf',
            headers={
                'Content-Disposition': f'attachment; filename=performance-report-{session_id}.pdf',
            },
        )
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


# ============ WebSocket Events ============

@sio.event
async def connect(sid, environ):
    logger.info(f'Client connected: {sid}')


@sio.event
async def disconnect(sid):
    logger.info(f'Client disconnected: {sid}')


# ============ Static Files (Production) ============

FRONTEND_DIST = os.path.join(os.path.dirname(__file__), '..', 'frontend', 'dist')
if os.path.exists(FRONTEND_DIST):
    app.mount('/', StaticFiles(directory=FRONTEND_DIST, html=True), name='static')
    logger.info(f'Static files serving from: {FRONTEND_DIST}')


# ============ Main Entry ============

if __name__ == '__main__':
    uvicorn.run(
        'main:socket_app',
        host='0.0.0.0',
        port=PORT,
        reload=False,
        log_level='info',
    )