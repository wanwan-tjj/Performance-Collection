from io import BytesIO

from openpyxl import load_workbook

from utils.report_generator import ReportGenerator


def point(timestamp, fps, valid=None):
    data = {
        'timestamp': timestamp,
        'fps': {'fps': fps, 'jankRate': 0},
        'cpu': {'system': 10, 'app': 5},
        'gpu': {'usage': 20},
        'memory': {'pss': 100},
        'temperature': {'battery': 40},
        'battery': {'level': 80},
        'network': {'latency': 10},
    }
    if valid is not None:
        data['_meta'] = {'metrics': {'fps': {'valid': valid}}}
    return data


def test_summary_excludes_invalid_samples_and_reports_availability():
    reports = ReportGenerator()
    reports.create_session('s1', {})
    reports.add_data('s1', point(1000, 60, True))
    reports.add_data('s1', point(2000, 0, False))

    summary = reports.get_session_summary('s1')

    assert summary['fps']['avg'] == 60
    assert summary['fps']['validSamples'] == 1
    assert summary['fps']['invalidSamples'] == 1
    assert summary['fps']['availability'] == 50.0


def test_summary_keeps_legacy_samples_without_metrics_metadata():
    reports = ReportGenerator()
    reports.create_session('s1', {})
    reports.add_data('s1', point(1000, 60))
    reports.add_data('s1', point(2000, 0))

    summary = reports.get_session_summary('s1')

    assert summary['fps']['avg'] == 30
    assert summary['fps']['validSamples'] == 2


def test_active_session_keeps_latest_points_and_tracks_drops():
    reports = ReportGenerator(max_sessions=5, max_points_per_session=3, max_total_points=10)
    reports.create_session('active', {})
    reports.set_active_session('active')
    for index in range(5):
        reports.add_data('active', point(index, index))

    assert [item['timestamp'] for item in reports.get_session_data('active')] == [2, 3, 4]
    assert reports.get_session('active')['droppedDataPoints'] == 2


def test_limits_evict_oldest_inactive_sessions_and_total_points():
    reports = ReportGenerator(max_sessions=2, max_points_per_session=10, max_total_points=4)
    for sid in ('s1', 's2', 's3'):
        reports.create_session(sid, {})
        reports.add_data(sid, point(1, 1))
        reports.add_data(sid, point(2, 2))

    assert list(reports.data_sessions) == ['s2', 's3']
    assert sum(len(session['data']) for session in reports.data_sessions.values()) <= 4
    assert all('droppedDataPoints' in item for item in reports.get_all_sessions())
