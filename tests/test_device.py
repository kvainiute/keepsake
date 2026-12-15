def test_clear_cache_asks_the_browser_to_drop_only_its_cache(client):
    res = client.post("/api/clear-cache")
    assert res.status_code == 204
    assert res.headers["Clear-Site-Data"] == '"cache"'
    assert "set-cookie" not in res.headers


def test_clear_cache_is_post_only(client):
    assert client.get("/api/clear-cache").status_code == 405
