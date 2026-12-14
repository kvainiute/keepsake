def test_health_reports_region(client):
    res = client.get("/api/health")
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "ok"
    assert body["region"] == "local"  # "fra1" on Vercel
