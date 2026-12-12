import io
import time
import zipfile

BASE = "https://www.eliteguias.com/guias/j/jdp/juego-de-prueba.php"


def test_root(client):
    assert client.get("/api/").json() == {"message": "EliteGuías Downloader API"}


def test_search(client):
    r = client.get("/api/search", params={"q": "prueba"})
    assert r.status_code == 200
    names = [x["name"] for x in r.json()["results"]]
    assert names == ["Juego de Prueba", "Juego de Prueba II"]
    assert r.json()["results"][0] == {"name": "Juego de Prueba", "url": BASE, "slug": "juego-de-prueba"}
    # Sin acentos / mayúsculas, varias palabras
    assert [x["name"] for x in client.get("/api/search", params={"q": "JUGANDO zarago"}).json()["results"]] == [
        "Jugando en Zaragoza"
    ]
    assert client.get("/api/search", params={"q": ""}).json() == {"results": []}


def test_game_detail_and_cache(client):
    r = client.get("/api/game", params={"url": BASE, "refresh": "false"})
    assert r.status_code == 200
    g = r.json()
    expected_keys = {"url", "banner", "cached_at", "cover", "developer", "hltb", "metacritic_link",
                     "metacritic_score", "platform", "publisher", "release", "screenshots", "sections",
                     "slug", "title", "youtube_embed", "youtube_link"}
    assert set(g) == expected_keys
    assert g["metacritic_score"] == 88
    assert g["metacritic_link"] == "https://www.metacritic.com/game/juego-de-prueba/"
    assert g["youtube_embed"] == "https://www.youtube.com/embed/abcdefghijk"
    assert g["youtube_link"].startswith("https://www.youtube.com/results?search_query=")
    assert g["hltb"]["main"] == 10.04
    assert len(g["screenshots"]) == 2
    # Segunda llamada: caché (mismo cached_at)
    g2 = client.get("/api/game", params={"url": BASE, "refresh": "false"}).json()
    assert g2["cached_at"] == g["cached_at"]
    time.sleep(0.01)
    g3 = client.get("/api/game", params={"url": BASE, "refresh": "true"}).json()
    assert g3["cached_at"] != g["cached_at"]


def test_game_invalid_url(client):
    r = client.get("/api/game", params={"url": "http://localhost/x.php"})
    assert r.status_code == 400


def test_pdf(client):
    url = "https://www.eliteguias.com/guias/j/jdp/juego-de-prueba-p1.php"
    r = client.get("/api/pdf", params={"url": url, "name": "1 - Inicio", "inline": "false"})
    assert r.status_code == 200
    assert r.headers["content-type"] == "application/pdf"
    assert r.content.startswith(b"%PDF")
    assert r.headers["content-disposition"].startswith('attachment; filename="1 - Inicio.pdf"')
    r2 = client.get("/api/pdf", params={"url": url, "name": "1 - Inicio", "inline": "true"})
    assert r2.headers["content-disposition"].startswith("inline")


def test_zip_flow(client):
    items = [
        {"url": "https://www.eliteguias.com/guias/j/jdp/juego-de-prueba-p1.php", "name": "1 - Inicio"},
        {"url": "https://www.eliteguias.com/guias/j/jdp/juego-de-prueba-p2.php", "name": "2 - Cueva oscura"},
    ]
    job_id = client.post("/api/pdf/zip/start", json={"items": items, "title": "Juego de Prueba"}).json()["job_id"]
    status = None
    for _ in range(100):
        status = client.get(f"/api/pdf/zip/status/{job_id}").json()
        if status["status"] != "running":
            break
        time.sleep(0.1)
    assert status["status"] == "ready", status
    assert status["total"] == 2 and status["done"] == 2 and status["error"] is None
    r = client.get(f"/api/pdf/zip/download/{job_id}")
    assert r.status_code == 200
    assert r.headers["content-type"] == "application/zip"
    names = zipfile.ZipFile(io.BytesIO(r.content)).namelist()
    assert names == ["1 - Inicio.pdf", "2 - Cueva oscura.pdf"]


def test_zip_unknown_job(client):
    assert client.get("/api/pdf/zip/status/nada").status_code == 404
    assert client.get("/api/pdf/zip/download/nada").status_code == 404


def test_zip_validation(client):
    assert client.post("/api/pdf/zip/start", json={"items": []}).status_code == 422
