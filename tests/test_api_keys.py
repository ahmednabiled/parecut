from httpx import ASGITransport, AsyncClient

from tests.helpers import register


async def test_api_key_lifecycle_and_bearer_auth(app, client):
    await register(client, email="mcpuser@parecut.app")

    # Initially no keys
    list_res = await client.get("/api/profile/api-keys")
    assert list_res.status_code == 200
    assert list_res.json() == []

    # Create key
    create_res = await client.post(
        "/api/profile/api-keys", json={"name": "Studio MCP"}
    )
    assert create_res.status_code == 201
    created = create_res.json()
    raw_key = created["api_key"]
    assert raw_key.startswith("parecut_sk_")
    assert created["name"] == "Studio MCP"
    assert created["key_prefix"].startswith("parecut_sk_")

    # Authenticate with a brand-new cookie-less client using Bearer API key
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as mcp_client:
        me_res = await mcp_client.get(
            "/api/profile",
            headers={"Authorization": f"Bearer {raw_key}"},
        )
        assert me_res.status_code == 200
        assert me_res.json()["user"]["email"] == "mcpuser@parecut.app"

    # last_used_at is populated
    list_after = (await client.get("/api/profile/api-keys")).json()
    assert len(list_after) == 1
    assert list_after[0]["last_used_at"] is not None

    # Revoke key
    del_res = await client.delete(f"/api/profile/api-keys/{created['id']}")
    assert del_res.status_code == 204

    # Revoked key is immediately rejected
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as mcp_client:
        rejected = await mcp_client.get(
            "/api/profile",
            headers={"Authorization": f"Bearer {raw_key}"},
        )
        assert rejected.status_code == 401
