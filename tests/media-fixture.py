"""Exercise actual gallery-dl / yt-dlp postprocessing with local test clips and synthetic X responses."""
import contextlib
import json
from pathlib import Path
import socket
import sys

from gallery_dl import extractor
from gallery_dl.extractor.twitter import TwitterExtractor, TwitterTweetExtractor
from yt_dlp.extractor.twitter import TwitterIE, TwitterBroadcastIE, TwitterSpacesIE
from yt_dlp.extractor.youtube import YoutubeIE
from yt_dlp.postprocessor.sponsorblock import SponsorBlockPP

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "server" / "media"))
import worker

payload = json.load(sys.stdin)
base = payload.pop("fixture_url")
assert base.startswith("http://127.0.0.1:")
assert not payload["options"]["browser"]
assert payload["allowLocal"] and payload["options"]["direct"]

def only_fixture(event, args):
    if event == "socket.connect" and args[0].family in (socket.AF_INET, socket.AF_INET6):
        if args[1][:2] != ("127.0.0.1", int(base.rpartition(":")[-1])):
            raise PermissionError("Offline test only")


sys.addaudithook(only_fixture)
for path, kind in {
    "example/media": "media", "example/timeline": "timeline", "example/with_replies": "with-replies",
    "example/likes": "likes", "example/highlights": "highlights", "example/photo": "avatar",
    "example/header_photo": "background", "i/bookmarks": "bookmark", "search?q=test&f=live": "search",
}.items():
    assert extractor.find("https://x.com/" + path).subcategory == kind


def tweets(self):
    common = {
        "lang": "zh", "entities": {}, "user": {"id_str": "10", "screen_name": "example", "name": "示例"},
        "favorite_count": 17, "full_text": "这是一条图文测试帖。",
        "created_at": "Mon Dec 21 02:00:00 +0000 2026",
    }
    photo = {"type": "photo", "media_url_https": base + "/sample.jpg", "original_info": {"width": 480, "height": 270}}
    video = {"type": "video", "video_info": {"duration_millis": 4000, "variants": [
        {"bitrate": 10, "url": base + "/wrong.mp4"}, {"bitrate": 10000, "url": base + "/clip.mp4"}]},
        "original_info": photo["original_info"]}
    yield {**common, "id_str": "12345", "extended_entities": {"media": [photo, video, {**video, "type": "animated_gif"}]}}
    self._update_cursor("test_cursor+12==")
    yield {**common, "id_str": "12346", "full_text": "仅文字测试。"}
    yield {**common, "id_str": "12347", "retweeted_status_id_str": "12346"}
    yield {**common, "id_str": "12348", "quoted_by_id_str": "12346"}


def media(self, url):
    item = {
        "url": base + "/clip.mp4", "id": "98765", "title": "测试原片", "ext": "mp4", "duration": 4,
        "thumbnail": base + "/sample.jpg", "description": "本机录制测试", "uploader_id": "example",
        "upload_date": "20261221", "chapters": [
            {"start_time": 0, "end_time": 2, "title": "第一段"},
            {"start_time": 2, "end_time": 4, "title": "第二段"}],
        "subtitles": {"en": [{"url": base + "/captions.vtt"}], "zh": [{"url": base + "/captions.vtt"}]},
    }
    if payload["options"]["type"] == "live":
        return {**item, "url": base + "/live.m3u8", "is_live": True, "duration": None, "protocol": "m3u8"}
    if "/i/spaces/" in url:
        return {"url": base + "/audio.m3u8", "id": "A1234567890bc", "title": "Space",
                "protocol": "m3u8_native", "ext": "m4a", "vcodec": "none", "acodec": "aac"}
    if payload["options"]["mode"] == "gallery" or "multiple" in url:
        entries = [item, {**item, "id": "98766", "url": base + "/second.mp4", "title": "第二条测试"}]
        return self.playlist_result(entries, playlist_id="12345")
    return item


TwitterExtractor.login = lambda self: None
TwitterTweetExtractor.tweets = tweets
TwitterIE._real_extract = media
TwitterBroadcastIE._real_extract = media
TwitterSpacesIE._real_extract = media
YoutubeIE.initialize = lambda self: None
YoutubeIE._real_extract = media
SponsorBlockPP._get_sponsor_segments = lambda self, video_id, service: [
    {"category": "sponsor", "segment": [2.0, 4.0], "videoDuration": 4, "actionType": "skip"}]
with contextlib.redirect_stdout(sys.stderr):
    sys.exit(worker.main(payload) or 0)
