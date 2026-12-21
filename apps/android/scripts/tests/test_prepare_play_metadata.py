from __future__ import annotations

import importlib.util
import json
import struct
import sys
import tempfile
import unittest
import zlib
from pathlib import Path


SCRIPT_PATH = Path(__file__).resolve().parents[1] / "prepare-play-metadata.py"
SPEC = importlib.util.spec_from_file_location("prepare_play_metadata", SCRIPT_PATH)
assert SPEC and SPEC.loader
prepare_play_metadata = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = prepare_play_metadata
SPEC.loader.exec_module(prepare_play_metadata)


class PreparePlayMetadataTest(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name) / "android"
        self.output = self.root / "build" / "play-metadata"
        self._write_fixture()

    def test_reviewed_output_uses_canonical_names_and_excludes_drafts(self) -> None:
        summary = prepare_play_metadata.prepare_metadata(
            android_root=self.root,
            output_dir=self.output,
            include_drafts=False,
        )

        self.assertEqual(summary.locales, ("en-US",))
        self.assertEqual(summary.listing_files, 3)
        self.assertEqual(summary.image_files, 2)
        self.assertEqual(
            (self.output / "en-US" / "short_description.txt").read_text(encoding="utf-8"),
            "Export Health Connect data to files you control.\n",
        )
        self.assertTrue(
            (self.output / "en-US" / "images" / "phoneScreenshots" / "1.png").is_file()
        )
        self.assertFalse((self.output / "de-DE").exists())

    def test_include_drafts_emits_every_configured_locale(self) -> None:
        summary = prepare_play_metadata.prepare_metadata(
            android_root=self.root,
            output_dir=self.output,
            include_drafts=True,
        )

        self.assertEqual(summary.locales, ("en-US", "de-DE"))
        self.assertTrue((self.output / "de-DE" / "full_description.txt").is_file())

    def test_unmapped_android_ui_locale_fails(self) -> None:
        extra = self.root / "app" / "src" / "main" / "res" / "values-fr"
        extra.mkdir(parents=True)
        (extra / "strings.xml").write_text("<resources />\n", encoding="utf-8")

        with self.assertRaisesRegex(
            prepare_play_metadata.ValidationError,
            "Android UI locales missing",
        ):
            prepare_play_metadata.prepare_metadata(
                android_root=self.root,
                output_dir=self.output,
                include_drafts=True,
            )

    def test_default_title_change_fails(self) -> None:
        title = self.root / "play-console" / "listing" / "en-US" / "title.txt"
        title.write_text("Health.md Export\n", encoding="utf-8")

        with self.assertRaisesRegex(
            prepare_play_metadata.ValidationError,
            "default title must remain exactly",
        ):
            prepare_play_metadata.prepare_metadata(
                android_root=self.root,
                output_dir=self.output,
                include_drafts=False,
            )

    def test_screenshot_template_ids_must_match(self) -> None:
        template_path = self.root / "play-store-screenshots" / "locales" / "de-DE.json"
        template = json.loads(template_path.read_text(encoding="utf-8"))
        template["slides"] = list(reversed(template["slides"]))
        template_path.write_text(json.dumps(template), encoding="utf-8")

        with self.assertRaisesRegex(
            prepare_play_metadata.ValidationError,
            "IDs/order differ",
        ):
            prepare_play_metadata.prepare_metadata(
                android_root=self.root,
                output_dir=self.output,
                include_drafts=True,
            )

    def test_screenshot_with_alpha_channel_fails(self) -> None:
        screenshot = (
            self.root
            / "play-console"
            / "screenshots"
            / "en-US"
            / "phone"
            / "1.png"
        )
        write_png(screenshot, width=320, height=640, color_type=6)

        with self.assertRaisesRegex(
            prepare_play_metadata.ValidationError,
            "must not contain an alpha channel",
        ):
            prepare_play_metadata.prepare_metadata(
                android_root=self.root,
                output_dir=self.output,
                include_drafts=False,
            )

    def _write_fixture(self) -> None:
        for qualifier in ("values", "values-de"):
            resource = self.root / "app" / "src" / "main" / "res" / qualifier
            resource.mkdir(parents=True, exist_ok=True)
            (resource / "strings.xml").write_text("<resources />\n", encoding="utf-8")

        manifest = {
            "schemaVersion": 1,
            "defaultLocale": "en-US",
            "locales": [
                {
                    "resourceQualifier": "values",
                    "playLocale": "en-US",
                    "status": "reviewed",
                    "direction": "ltr",
                },
                {
                    "resourceQualifier": "values-de",
                    "playLocale": "de-DE",
                    "status": "draft",
                    "direction": "ltr",
                },
            ],
        }
        manifest_path = self.root / "play-console" / "locales.json"
        manifest_path.parent.mkdir(parents=True, exist_ok=True)
        manifest_path.write_text(json.dumps(manifest), encoding="utf-8")

        for locale, title in (
            ("en-US", prepare_play_metadata.EXPECTED_DEFAULT_TITLE),
            ("de-DE", "Health.md – Datenexport"),
        ):
            listing = self.root / "play-console" / "listing" / locale
            listing.mkdir(parents=True, exist_ok=True)
            (listing / "title.txt").write_text(title + "\n", encoding="utf-8")
            (listing / "short-description.txt").write_text(
                "Export Health Connect data to files you control.\n",
                encoding="utf-8",
            )
            (listing / "full-description.txt").write_text(
                "Health.md exports Health Connect records to Markdown, JSON and CSV. "
                "FHIR records remain read-only.\n",
                encoding="utf-8",
            )
            write_template(
                self.root / "play-store-screenshots" / "locales" / f"{locale}.json",
                locale=locale,
                status="reviewed" if locale == "en-US" else "draft",
            )

        phone = self.root / "play-console" / "screenshots" / "en-US" / "phone"
        write_png(phone / "1.png", width=320, height=640)
        write_png(phone / "2.png", width=320, height=640)


class AuthoredSubscriptionDescriptionsTest(unittest.TestCase):
    def authored_descriptions(self) -> dict[str, str]:
        root = SCRIPT_PATH.parents[1]
        default, locales = prepare_play_metadata.load_locale_config(root)
        return {
            locale.play_locale: prepare_play_metadata.validate_listing(root, locale, default)["full_description.txt"]
            for locale in locales
        }

    def test_every_authored_locale_describes_conditional_trial_and_both_purchase_types(self) -> None:
        # Pin the billing concepts, not the surrounding health-feature prose.
        # Include draft locales: they must not silently retain the old free quota.
        terms = {
            "en-US": ["weekly/yearly", "Eligible first-time", "7 days free", "auto-renew", "one-time", "no trial", "permanent"],
            "ar": ["أسبوعيًا", "سنويًا", "المؤهلون", "7 أيام مجانًا", "تلقائيًا", "فورًا", "دون تجربة", "الدائم"],
            "bn-BD": ["সাপ্তাহিক/বার্ষিক", "যোগ্য", "7 দিন বিনামূল্যে", "স্বয়ংক্রিয়ভাবে", "এককালীন", "ট্রায়াল নেই", "স্থায়ী"],
            "de-DE": ["Wochen-/Jahresabo", "Berechtigte", "7 Tage gratis", "automatisch", "sofort einmalig", "ohne Testphase", "dauerhafter"],
            "es-ES": ["semanal/anual", "elegibles", "7 días gratis", "automáticamente", "inmediatamente", "pago único", "sin prueba", "permanente"],
            "fr-FR": ["hebdomadaire/annuel", "éligibles", "7 jours gratuits", "automatique", "immédiatement", "un seul paiement", "sans essai", "permanents"],
            "hi-IN": ["साप्ताहिक/वार्षिक", "योग्य", "7 दिन मुफ़्त", "अपने आप", "तुरंत", "एकमुश्त", "ट्रायल नहीं", "स्थायी"],
            "ja-JP": ["週額・年額", "対象", "7日間無料", "自動更新", "一括", "購入時", "トライアルはありません", "永久"],
            "kk": ["апталық/жылдық", "Талаптарға сай", "7 күн тегін", "автоматты", "бірден", "бір рет", "сынақ мерзімі жоқ", "тұрақты"],
            "nl-NL": ["week-/jaarabonnement", "in aanmerking komen", "7 dagen gratis", "automatisch", "direct eenmalig", "zonder proefperiode", "permanente"],
            "pa": ["ਹਫ਼ਤਾਵਾਰੀ/ਸਾਲਾਨਾ", "ਯੋਗ", "7 ਦਿਨ ਮੁਫ਼ਤ", "ਆਪਣੇ ਆਪ", "ਤੁਰੰਤ ਇੱਕ ਵਾਰ", "ਅਜ਼ਮਾਇਸ਼ ਨਹੀਂ", "ਸਥਾਈ"],
            "pt-BR": ["semanal/anual", "elegíveis", "7 dias grátis", "automática", "imediatamente", "pagamento único", "sem teste", "permanente"],
            "ro": ["săptămânal/anual", "eligibili", "7 zile gratuite", "automat", "imediat", "o singură dată", "fără probă", "permanent"],
            "ru-RU": ["недельная/годовая", "отвечающим условиям", "7 дней бесплатно", "автоматически", "сразу разовым", "без пробного", "постоянный"],
            "uk": ["тижнева/річна", "відповідають умовам", "7 днів безкоштовно", "автоматично", "відразу одним", "без пробного", "постійний"],
            "zh-CN": ["按周或按年", "符合条件", "7天", "自动续订", "立即", "一次性", "不含试用", "永久"],
            # Draft locales (2026-12-21): machine-drafted, pending native review.
            "da-DK": ["ugentligt/årligt", "der opfylder betingelserne", "7 dage gratis", "fornyes abonnementet automatisk", "engangskøb", "uden prøveperiode", "permanent"],
            "fi-FI": ["viikko- tai vuositilausta", "Ehdot täyttävät", "7 päivää maksutta", "uusiutuu automaattisesti", "kertaostona", "ilman kokeilujaksoa", "pysyvä"],
            "hu-HU": ["heti/éves", "jogosult", "7 napig ingyen", "automatikusan megújul", "egyszeri vásárlás", "próbaidőszak nélkül", "végleges hozzáférés"],
            "id": ["mingguan/tahunan", "yang memenuhi syarat", "7 hari gratis", "diperpanjang otomatis", "satu kali", "tanpa uji coba", "permanen"],
            "it-IT": ["settimanale/annuale", "idonei", "7 giorni gratis", "si rinnova automaticamente", "una tantum", "senza prova", "permanente"],
            "iw-IL": ["שבועי/שנתי", "זכאים", "7 ימים בחינם", "מתחדש אוטומטית", "חד-פעמית", "ללא תקופת ניסיון", "קבועה"],
            "ko-KR": ["주간/연간", "자격을 갖춘", "7일간 무료", "자동 갱신", "일회성 구매", "체험 기간 없이", "영구 이용 권한"],
            "no-NO": ["ukentlig/årlig", "Kvalifiserte", "7 dager gratis", "fornyes abonnementet automatisk", "engangskjøp", "uten prøveperiode", "permanent"],
            "pl-PL": ["tygodniowej/rocznej", "Uprawnieni", "7 dni za darmo", "odnawia się automatycznie", "jednorazowy zakup", "bez okresu próbnego", "stały dostęp"],
            "sv-SE": ["vecko- eller årsprenumeration", "Berättigade", "7 dagar gratis", "förnyas prenumerationen automatiskt", "engångsköp", "utan provperiod", "permanent"],
            "ta-IN": ["வாராந்திர/வருடாந்திர", "தகுதியுள்ள", "7 நாட்கள் இலவசம்", "தானாகப் புதுப்பிக்கப்படும்", "ஒருமுறை வாங்குதல்", "சோதனைக் காலம் இல்லை", "நிரந்தர"],
            "th": ["รายสัปดาห์/รายปี", "ที่มีสิทธิ์", "ใช้ฟรี 7 วัน", "ต่ออายุอัตโนมัติ", "การซื้อครั้งเดียว", "ไม่มีช่วงทดลอง", "สิทธิ์การเข้าถึงถาวร"],
            "tr-TR": ["haftalık/yıllık", "Uygun", "7 gün ücretsiz", "otomatik olarak yenilenir", "tek seferlik", "deneme olmadan", "kalıcı erişim"],
            "ur": ["ہفتہ وار/سالانہ", "اہل", "7 دن مفت", "خود بخود تجدید", "ایک بار کی خریداری", "بغیر ٹرائل", "مستقل"],
            "vi": ["theo tuần/năm", "đủ điều kiện", "dùng miễn phí 7 ngày", "tự động gia hạn", "mua một lần", "không có dùng thử", "vĩnh viễn"],
            "zh-TW": ["每週/每年", "符合資格", "免費試用 7 天", "自動續訂", "一次性購買", "不含試用", "永久存取權"],
        }
        descriptions = self.authored_descriptions()
        self.assertEqual(set(descriptions), set(terms))
        for locale, description in descriptions.items():
            with self.subTest(locale=locale):
                payment = description.rsplit("\n\n", 1)[-1]
                self.assertIn("Google Play", payment)
                for term in terms[locale]:
                    self.assertIn(term.casefold(), payment.casefold())

    def test_billing_copy_does_not_hardcode_prices(self) -> None:
        for locale, description in self.authored_descriptions().items():
            with self.subTest(locale=locale):
                payment = description.rsplit("\n\n", 1)[-1]
                self.assertNotRegex(payment, r"[$€£¥₹₽₴₸]|\d+[.,]\d{2}")


def write_template(path: Path, locale: str, status: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    template = {
        "schemaVersion": 1,
        "locale": locale,
        "status": status,
        "direction": "ltr",
        "slides": [
            {
                "id": slide_id,
                "headline": f"Headline {index}",
                "supportingLine": f"Supporting line {index}",
            }
            for index, slide_id in enumerate(prepare_play_metadata.EXPECTED_SLIDE_IDS, start=1)
        ],
    }
    path.write_text(json.dumps(template), encoding="utf-8")


def write_png(path: Path, width: int, height: int, color_type: int = 2) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    channels = 4 if color_type == 6 else 3
    pixel = bytes([0] * channels)
    raw = b"".join(b"\x00" + pixel * width for _ in range(height))
    ihdr = struct.pack(">IIBBBBB", width, height, 8, color_type, 0, 0, 0)

    def chunk(name: bytes, data: bytes) -> bytes:
        return (
            struct.pack(">I", len(data))
            + name
            + data
            + struct.pack(">I", zlib.crc32(name + data) & 0xFFFFFFFF)
        )

    path.write_bytes(
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", zlib.compress(raw))
        + chunk(b"IEND", b"")
    )


if __name__ == "__main__":
    unittest.main()
