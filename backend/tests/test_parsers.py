from conftest import FIX

from app.pdf.render import extract_content
from app.scrapers import eliteguias, metacritic, youtube
from app.utils import normalize, safe_filename

BASE = "https://www.eliteguias.com/guias/j/jdp/juego-de-prueba.php"


def test_letter_page():
    rows = eliteguias.parse_letter_page((FIX / "letter_j.html").read_bytes(),
                                        "https://www.eliteguias.com/guias/j/guias_j.php")
    assert [r["name"] for r in rows] == ["Juego de Prueba", "Juego de Prueba II", "Jugando en Zaragoza"]
    assert rows[0]["url"] == BASE
    assert rows[0]["slug"] == "juego-de-prueba"


def test_letter_urls():
    urls = eliteguias.letter_page_urls("https://www.eliteguias.com")
    assert len(urls) == 27
    assert urls[0].endswith("/guias/0/guias_0.php")
    assert urls[-1].endswith("/guias/z/guias_z.php")


def test_game_page():
    g = eliteguias.parse_game_page((FIX / "guide.html").read_bytes(), BASE)
    assert g["title"] == "Juego de Prueba"
    assert g["platform"] == "PC, Playstation 5"
    assert g["developer"] == "Estudio Ficticio"
    assert g["publisher"] == "Editora Ficticia"
    assert g["release"] == "1 Enero 2025"
    assert g["banner"] == "https://www.eliteguias.com/img/guias/juego-de-prueba.jpg"
    assert g["cover"] == "https://www.eliteguias.com/img/portada/juego-de-prueba.jpg"
    groups = g["sections"]
    assert [x["group"] for x in groups] == ["Recorrido principal", "Otros"]
    items = [i for grp in groups for i in grp["items"]]
    assert [i["index"] for i in items] == [1, 2, 3, 4]
    assert items[0] == {
        "index": 1,
        "name": "Inicio",
        "url": "https://www.eliteguias.com/guias/j/jdp/juego-de-prueba-p1.php",
        "filename": "1 - Inicio",
    }
    assert items[1]["filename"] == "2 - Cueva oscura"  # ':' no es válido en nombres de archivo
    assert items[2]["url"] == "https://www.ejemplo-externo.com/guia-jdp"


def test_section_images():
    imgs = eliteguias.parse_section_images((FIX / "section.html").read_bytes(),
                                           "https://www.eliteguias.com/guias/j/jdp/juego-de-prueba-p1.php")
    assert imgs == [
        "https://www.eliteguias.com/img/juegos/juego-de-prueba/inicio_1.jpg",
        "https://www.eliteguias.com/img/juegos/juego-de-prueba/inicio_2.jpg",
    ]


def test_extract_content_removes_ads_and_scripts():
    title, html = extract_content((FIX / "section.html").read_bytes(),
                                  "https://www.eliteguias.com/guias/j/jdp/juego-de-prueba-p1.php")
    assert "adsbygoogle" not in html and "tracking" not in html
    assert "Guía Juego de Prueba" in html and "Contenido de una nota" in html
    assert 'src="https://www.eliteguias.com/img/juegos/juego-de-prueba/inicio_1.jpg"' in html


def test_helpers():
    assert normalize("Pokémon: Edición ¡Oro!") == "pokemon edicion oro"
    assert safe_filename('1 - A/B: "C"?') == "1 - A B C"
    assert metacritic.metacritic_url("The Legend of Zelda: A Link Between Worlds") == \
        "https://www.metacritic.com/game/the-legend-of-zelda-a-link-between-worlds/"
    assert metacritic.metacritic_url("Assassin's Creed") == "https://www.metacritic.com/game/assassins-creed/"
    assert youtube.first_video_id('x "videoId":"8meEf-urfzo" y') == "8meEf-urfzo"
    assert eliteguias.is_guide_url(BASE)
    assert not eliteguias.is_guide_url("http://127.0.0.1/guias/a/b/c.php")
