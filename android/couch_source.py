"""Select the portable parts of Couch Potato at the pinned revision.

Changes apply exclusively to the staged Kotlin copies. Use named boundaries,
so a refactor in a future upstream revision fails during preparation.
"""
import json
import re


def section(text, start, stop, replacement=""):
    begin = text.index(start)
    return text[:begin] + replacement + text[text.index(stop, begin + len(start)):]


def replace(text, old, new):
    if old not in text:
        raise ValueError(f"Missing Kotlin source marker {old!r}")
    return text.replace(old, new)


def stage(name, text):
    if name == "Entities":
        # Keep the upstream entities and behavior. Store via kotlinx.serialization.
        text = re.sub(r"@ColumnInfo\([^)]+\) |@PrimaryKey ", "", text)
        text = re.sub(r"@Entity\([^)]+\)", "@kotlinx.serialization.Serializable", text)
        text = replace(text, "UUID.randomUUID()", "kotlin.uuid.Uuid.random()")
    elif name == "Preferences":
        text = section(text, "private val Context.settingsStore", "@Immutable")
        text = text[:text.index("/** User settings backed")]
        text = replace(text, "@Immutable", "@Immutable\n@kotlinx.serialization.Serializable")
    elif name == "TvMazeClient":
        text = section(text, "/**", "// DTOs")
    elif name == "AppRoot":
        text = section(text, ", deepLink: Uri?", ") {")
        text = section(text, "    LaunchedEffect(deepLink)", "    val itemColors",
                       "    sim.couch.BindActivity(container.activity, navController, currentDestination)\n\n")
        text = replace(text, "                composable<AskRoute> { AskScreen(actions) }\n", "")
        text = replace(text, "    fun openAsk() = nav.navigate(AskRoute)\n", "")
    elif name == "BrowseScreen":
        text = section(text, "    val aiStatus by", "    Scaffold(",
                       "    sim.couch.BindSearch(container.activity, vm)\n\n")
        text = replace(text, "if (aiStatus.isOffered) actions::openAsk else null", "null")
        text = section(text, "emptyFootnote = if (!container.catalog.hasTmdb)", "\n",
                       'emptyFootnote = "Series only in this catalog snapshot.",')
    elif name == "TonightScreen":
        text = replace(text, " Movie charts and prices from Apple. Add a TMDB key in Settings for the full catalog.",
                       " Offline catalog snapshot.")
    elif name == "ShuffleViewModel":
        text = replace(text, "        container.ai.checkIfNeeded()\n", "")
        text = replace(text, "        startPitch(winner)\n", "")
        text = section(text, "    /** Streams a short pitch", "    private fun clearPitch")
    elif name in ("Artwork", "Tiles"):
        text = replace(text, "    val context = LocalContext.current\n", "")
        text = re.sub(r"ImageRequest.Builder\(context\).data\((\w+)\).crossfade\(true\).build\(\)", r"\1", text)
        text = replace(text, "AsyncImage(", "sim.couch.PosterImage(")
    elif name == "SettingsScreen":
        # Retain the original rank, nickname, service preferences and About.
        text = section(text, "    val keyStatus by", "    val colors")
        text = section(text, "    val context = ", "    val uriHandler")
        text = section(text, "    val scope = ", "    val settings = ")
        text = section(text, "    var keyDraft", "    LaunchedEffect(nickname)")
        text = section(text, "    val exportLauncher", "    Scaffold(")
        text = section(text, "        snackbarHost =", "        topBar =")
        text = section(text, "                    Hairline()\n                    RegionRow", "                }\n            }")
        text = section(text, '            item(key = "data")', '            item(key = "about")')
        text = section(text, "@Composable\nprivate fun RegionRow", "@Composable\nprivate fun RankCard")
        text = text[:text.index("@Composable\nprivate fun AiRow")]
        text = replace(text, "This product uses the TMDB API but is not endorsed or certified by TMDB.",
                       "This source build uses a local series catalog.")
    elif name == "PlannerViewModel":
        text = replace(text, "context: Context, ", "")
        text = re.sub(r" +Reminders\.[^\n]+\n", "", text)
    elif name == "PlannerScreen":
        # There is no system calendar or background alarm service in this build.
        text = replace(text, "day.dayOfMonth", "day.day")
        text = replace(text, "    val context = LocalContext.current\n", "")
        text = replace(text, "(context, night)", "(night)")
        text = section(text, "    val notificationLauncher", "    LaunchedEffect(")
        text = section(text, "                        onCalendar =", "                        modifier =")
        text = section(text, "            onPlan = { night, addToCalendar", "                vm.selectDay(",
                       "            onPlan = { night ->\n                vm.add(night)\n")
        text = replace(text, "    onCalendar: () -> Unit,\n", "")
        text = section(text, "                    Icon(\n                        Icons.Outlined.CalendarMonth,",
                       "                    if (night.note.isNotBlank())")
    elif name == "PlanNightSheet":
        text = replace(text, "    val settings = LocalAppContainer.current.settings.current\n", "")
        text = replace(text, "onPlan: (CouchNight, Boolean)", "onPlan: (CouchNight)")
        text = section(text, "    var remind by", "    var showDate by")
        text = section(text, '            Column(Modifier.padding(horizontal = 20.dp)) {\n                ToggleRow("Remind me"',
                       "            PrimaryButton(")
        text = text[:text.index("@Composable\nprivate fun ToggleRow")]
        text = replace(text, "remind = remind,", "remind = false,")
        text = replace(text, "                        addToCalendar,\n", "")
    if "System.currentTimeMillis()" in text:
        text = text.replace("System.currentTimeMillis()", "kotlin.time.Clock.System.now().toEpochMilliseconds()")
    if "String.CASE_INSENSITIVE_ORDER" in text:
        text = text.replace("String.CASE_INSENSITIVE_ORDER", "compareBy<String> { it.lowercase() }")
    # Kotlin/JVM extensions and java.time calls have Kotlin Multiplatform equivalents.
    if "java.time." in text or ".format(" in text:
        text = text.replace("\n\n", "\n\nimport sim.couch.platform.*\n", 1)
    drop = (
        "android.", "java.", "coil3.", "androidx.room.", "androidx.datastore.", "androidx.activity.",
        "androidx.core.", "androidx.compose.ui.platform.LocalContext", "kotlinx.coroutines.runBlocking",
        "com.nearbycoder.couchpotato.reminders.", "com.nearbycoder.couchpotato.domain.ai.",
        "com.nearbycoder.couchpotato.data.local.SettingsRepository", "com.nearbycoder.couchpotato.ui.ask.",
    )
    return "\n".join(line for line in text.splitlines()
                     if not (line.startswith("import ") and line[7:].startswith(drop) and line[7:] != "java.net.URLEncoder")) + "\n"


def prepare_couch(repo, package, sources, resources):
    files = [
        "domain/Models", "domain/Provider", "domain/WatchStatus", "domain/Mood", "domain/TitleFilter",
        "domain/Library", "domain/CouchRank", "data/local/Entities", "data/local/Preferences", "data/remote/TvMazeClient",
        "ui/components/Common", "ui/components/HeroCarousel", "ui/components/Posters", "ui/components/Tiles",
        "ui/components/Artwork", "ui/theme/Theme", "ui/navigation/AppState", "ui/navigation/Routes", "ui/navigation/AppRoot",
        "ui/browse/FilterRow", "ui/planner/PlanNightSheet", "ui/settings/SettingsScreen",
    ]
    for tab in ("Browse", "Tonight", "Watchlist", "Detail", "Shuffle", "Planner"):
        files += [f"ui/{tab.lower()}/{tab}{suffix}" for suffix in ("Screen", "ViewModel")]
    for filename in files:
        src = (package / filename).with_suffix(".kt")
        (sources / src.name).write_text(stage(src.stem, src.read_text()))

    # Data is already bundled in the upstream repository, with TVmaze attribution
    # in Tonight and Settings. The service index fixes the ordering of the feeds.
    catalog = repo / "docs/catalog/v1"
    index = json.loads((catalog / "index.json").read_text())
    # Bound each deserialization step. This keeps the browser responsive while
    # parsing the full catalog, without a separate HTTP request per provider.
    batches = []
    for service, size in index["services"].items():
        if not re.fullmatch("[a-z0-9-]+", service):
            raise ValueError(f"Unexpected service id {service!r}")
        rows = json.loads((catalog / f"{service}.json").read_text())
        if len(rows) != size or not rows:
            raise ValueError(f"Incomplete catalog for {service}")
        for start in range(0, len(rows), 40):
            batches.append(json.dumps({service: rows[start:start + 40]}, ensure_ascii=False, separators=(",", ":")))
    (resources / "files").mkdir(parents=True, exist_ok=True)
    (resources / "files/catalog.jsonl").write_text("\n".join(batches) + "\n")
