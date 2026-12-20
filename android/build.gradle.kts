plugins {
    kotlin("multiplatform") version "2.5.0"
    kotlin("plugin.serialization") version "2.5.0"
    id("org.jetbrains.kotlin.plugin.compose") version "2.5.0"
    id("org.jetbrains.compose") version "1.13.0"
}

val app = providers.gradleProperty("composeApp").getOrElse("thumb")
require(app in listOf("thumb", "couch")) { "Unknown Compose app: $app" }
val prepared = layout.projectDirectory.dir("../.work/compose/$app")
if (app != "thumb") layout.buildDirectory.set(prepared.dir("build"))

kotlin {
    wasmJs {
        if (providers.gradleProperty("composeTests").isPresent) nodejs {
            testTask {
                val preload = project.file("src/wasmJsTest/skiko-node.mjs")
                inputs.file(preload)
                environment("NODE_OPTIONS", "--import=" + preload.toURI().toASCIIString())
            }
        }
        browser {
            commonWebpackConfig { outputFileName = "app.js" }
        }
        binaries.executable()
    }
    sourceSets {
        wasmJsTest {
            kotlin.exclude(if (app == "thumb") "couch/**" else "thumb/**")
            dependencies {
                implementation(kotlin("test"))
                implementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.11.0")
            }
        }
        wasmJsMain {
            kotlin.exclude(if (app == "thumb") "couch/**" else "thumb/**")
            kotlin.srcDir(prepared.dir("src"))
            dependencies {
                implementation("org.jetbrains.compose.runtime:runtime:1.13.0")
                implementation("org.jetbrains.compose.foundation:foundation:1.13.0")
                implementation("org.jetbrains.compose.ui:ui:1.13.0")
                implementation("org.jetbrains.compose.material3:material3:1.13.0")
                implementation("org.jetbrains.compose.material:material-icons-extended:1.7.3")
                implementation("org.jetbrains.androidx.lifecycle:lifecycle-runtime-compose:2.11.0")
                implementation("org.jetbrains.kotlinx:kotlinx-coroutines-core:1.11.0")
                implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.12.0")
                implementation("org.jetbrains.compose.components:components-resources:1.13.0")
                if (app == "couch") {
                    implementation("org.jetbrains.compose.material3:material3-adaptive-navigation-suite:1.13.0")
                    implementation("org.jetbrains.androidx.lifecycle:lifecycle-viewmodel-compose:2.11.0")
                    implementation("org.jetbrains.androidx.navigation:navigation-compose:2.10.0")
                    implementation("org.jetbrains.kotlinx:kotlinx-datetime:0.7.1")
                }
            }
        }
    }
}

compose.resources {
    customDirectory("wasmJsMain", provider { prepared.dir("composeResources") })
    packageOfResClass = "sim.resources"
    generateResClass = always
}
