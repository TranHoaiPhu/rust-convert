import json
from src.stream_router.parser import tokenize_sse_stream


def test_tokenize_sse_stream_exact():
    frames = tokenize_sse_stream(["hello", "fire"], 2)
    assert len(frames) == 2
    assert json.loads(frames[0][1])["token"] == "hello"
