"""D19: level 0 clears a rating instead of failing validation."""

from services import skills as svc


async def test_level_zero_deletes_the_rating(client, monkeypatch):
    async def open_window(db):
        return None

    monkeypatch.setattr(svc, "_guard_window", open_window)
    skill = await client.post(
        "/api/skills", json={"name": "PyTest Skill D19", "category": "tech"}
    )
    if skill.status_code != 201:  # left over from an earlier run
        skill_id = next(
            s["id"]
            for s in (await client.get("/api/skills")).json()
            if s["name"] == "PyTest Skill D19"
        )
    else:
        skill_id = skill.json()["id"]

    r = await client.put(
        "/api/skills/ratings/me", json={"ratings": [{"skill_id": skill_id, "level": 3}]}
    )
    assert r.status_code == 200 and r.json()[str(skill_id)] == 3

    r = await client.put(
        "/api/skills/ratings/me", json={"ratings": [{"skill_id": skill_id, "level": 0}]}
    )
    assert r.status_code == 200, r.text
    assert str(skill_id) not in r.json()

    # clearing something never rated is a no-op, not an error
    r = await client.put(
        "/api/skills/ratings/me", json={"ratings": [{"skill_id": skill_id, "level": 0}]}
    )
    assert r.status_code == 200
