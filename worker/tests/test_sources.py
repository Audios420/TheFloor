"""The Senate's site refusing this server, and how each source fared (floor/senate.py, floor/sources.py)."""
import pytest

from floor import senate, sources


class R:
    def __init__(self, status, text="", url=senate.HOME):
        self.status_code, self.text, self.url = status, text, url


class S:
    def __init__(self, r):
        self.r, self.gets, self.posts = r, 0, 0

    def get(self, url, **kw):
        self.gets += 1
        return self.r

    def post(self, url, **kw):
        self.posts += 1
        return self.r


def test_a_403_is_a_refusal_and_is_asked_only_once():
    s = S(R(403, "<html><h1>Access Denied</h1></html>"))
    with pytest.raises(senate.Refused):
        senate.SenateClient(s).agree()
    assert (s.gets, s.posts) == (1, 0)


def test_a_page_without_a_token_is_an_ordinary_failure():
    with pytest.raises(RuntimeError) as e:
        senate.SenateClient(S(R(200, "<html>maintenance</html>"))).agree()
    assert not isinstance(e.value, senate.Refused)


def test_sources_keep_when_failures_began(db):
    c = db.c
    first = sources.record(c, "Senate", senate.Refused("the Senate's site answered 403 (access denied)"), refused=True)
    again = sources.record(c, "Senate", senate.Refused("the Senate's site answered 403 (access denied)"), refused=True)
    assert again["since"] == first["since"] and again["refused"] and not again["ok"]
    assert sources.record(c, "Senate")["ok"]
    after = sources.record(c, "Senate", "timed out")
    assert after["since"] == after["at"] and not after["refused"]
    assert set(c.execute("SELECT value FROM kv WHERE key = 'sources'").fetchone()["value"]) == {"Senate"}
