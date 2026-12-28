plugins {
    kotlin("android")
    id("com.android.library")
    id("kotlinx-serialization")
}

// The Kotlin routing bridge and its two libraries must be built together.
// Never silently package the older checked-in binaries with new JNI methods.
val nativeDir = layout.buildDirectory.dir("native/jni")
val buildProxyCore = tasks.register<Exec>("buildProxyCore") {
    val sdk = providers.environmentVariable("ROYTOOLS_NDK_SDK")
        .orElse(providers.environmentVariable("ANDROID_HOME"))
        .orElse(providers.environmentVariable("ANDROID_SDK_ROOT"))
    val go = providers.environmentVariable("ROYTOOLS_GO_ROOT")
        .orElse(providers.environmentVariable("LOCALAPPDATA").map { "$it/RoyToolsBuild/go" })
        .orElse(providers.environmentVariable("GOROOT"))
    val release = providers.gradleProperty("roytoolsVersion").getOrElse("2.3.4")
    val script = rootProject.file("scripts/build-native.ps1")
    inputs.files(script, fileTree("src/main/cpp"), fileTree("src/main/golang"), fileTree("src/foss/golang"))
    inputs.property("version", release)
    outputs.files(listOf("libclash.so", "libbridge.so").map { nativeDir.get().file("arm64-v8a/$it") })
    commandLine("pwsh", "-NoProfile", "-NonInteractive", "-File", script, "-BuildOnly",
        "-Version", release, "-GoRoot", go.orNull.orEmpty(), "-AndroidSdk", sdk.orNull.orEmpty())
}
android.sourceSets.getByName("main").jniLibs.setSrcDirs(listOf(nativeDir))
tasks.matching { it.name.startsWith("merge") && it.name.endsWith("JniLibFolders") }
    .configureEach { dependsOn(buildProxyCore) }

dependencies {
    implementation(project(":common"))
    implementation(libs.androidx.core)
    implementation(libs.kotlin.coroutine)
    implementation(libs.kotlin.serialization.json)
    testImplementation("junit:junit:4.13.2")
}
