package expo.modules.filetoolkit.medialibrary

import android.app.Activity
import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.provider.MediaStore
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class RenameRequest : Record {
    @Field val id: String = ""
    @Field val name: String = ""
}

private class Rename(val id: String, val uri: Uri, val name: String)

/** A rename waiting for the system's write confirmation: [left] still to do, [done] already renamed. */
private class PendingRename(val promise: Promise, val left: List<Rename>, val done: List<Map<String, String>>)

/** Shared photo/video library access: folder tree, permission (iOS) and the system Trash. */
class MediaLibraryModule : Module() {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private var pendingTrash: Promise? = null
    private var pendingRename: PendingRename? = null

    private val ctx: Context get() = appContext.reactContext ?: error("React context not available")

    override fun definition() = ModuleDefinition {
        Name("FTMediaLibrary")

        // Android permissions are requested from TypeScript (PermissionsAndroid).
        AsyncFunction("requestPermission") { promise: Promise -> promise.resolve("granted") }

        AsyncFunction("listFolders") { promise: Promise ->
            scope.launchFor(promise) {
                withContext(Dispatchers.IO) { MediaScanner.listFolders(ctx) }.map { f ->
                    mapOf(
                        "id" to f.path,
                        "name" to f.name,
                        "path" to f.displayPath,
                        "depth" to f.depth,
                        "photos" to f.photoCount,
                        "videos" to f.videoCount,
                        "totalPhotos" to f.totalPhotos,
                        "totalVideos" to f.totalVideos,
                    )
                }
            }
        }

        AsyncFunction("trash") { ids: List<String>, promise: Promise ->
            val uris = ids.mapNotNull { MediaRegistry.uriOf(it) }
            if (uris.isEmpty()) {
                promise.resolve(false)
                return@AsyncFunction
            }
            val activity = appContext.currentActivity
            if (activity == null) {
                promise.reject("E_NO_ACTIVITY", "No activity to show the confirmation", null)
                return@AsyncFunction
            }
            val sender = try {
                MediaStore.createTrashRequest(ctx.contentResolver, uris, true).intentSender
            } catch (e: Exception) {
                promise.reject("E_TRASH", e.message, e)
                return@AsyncFunction
            }
            pendingTrash = promise
            activity.runOnUiThread {
                try {
                    activity.startIntentSenderForResult(sender, TRASH_REQUEST, null, 0, 0, 0)
                } catch (e: Exception) {
                    pendingTrash = null
                    promise.reject("E_TRASH", e.message, e)
                }
            }
        }

        // Renames items (file name only; same folder). Items the app may not change directly are renamed after
        // the system's write confirmation. Resolves the items renamed, with the name each ended up with.
        AsyncFunction("rename") { requests: List<RenameRequest>, promise: Promise ->
            scope.launch {
                try {
                    val todo = requests.mapNotNull { r -> MediaRegistry.uriOf(r.id)?.let { Rename(r.id, it, r.name) } }
                    val done = applyRenames(todo)
                    val left = todo.filter { t -> done.none { it["id"] == t.id } }
                    val activity = appContext.currentActivity
                    if (left.isEmpty() || activity == null) {
                        promise.resolve(done)
                        return@launch
                    }
                    val sender = MediaStore.createWriteRequest(ctx.contentResolver, left.map { it.uri }).intentSender
                    pendingRename = PendingRename(promise, left, done)
                    withContext(Dispatchers.Main) {
                        try {
                            activity.startIntentSenderForResult(sender, RENAME_REQUEST, null, 0, 0, 0)
                        } catch (e: Exception) {
                            pendingRename = null
                            promise.resolve(done)
                        }
                    }
                } catch (e: Exception) {
                    promise.reject("E_RENAME", e.message, e)
                }
            }
        }

        OnActivityResult { _, payload ->
            if (payload.requestCode == TRASH_REQUEST) {
                pendingTrash?.resolve(payload.resultCode == Activity.RESULT_OK)
                pendingTrash = null
            }
            if (payload.requestCode == RENAME_REQUEST) {
                val p = pendingRename ?: return@OnActivityResult
                pendingRename = null
                if (payload.resultCode != Activity.RESULT_OK) {
                    p.promise.resolve(p.done)
                } else {
                    scope.launch { p.promise.resolve(p.done + applyRenames(p.left)) }
                }
            }
        }

        OnDestroy { scope.cancel() }
    }

    /** Renames what the app may change; the rest fail quietly (no write access yet) and are left out. */
    private suspend fun applyRenames(todo: List<Rename>): List<Map<String, String>> = withContext(Dispatchers.IO) {
        val resolver = ctx.contentResolver
        todo.mapNotNull { r ->
            runCatching {
                val values = ContentValues().apply { put(MediaStore.MediaColumns.DISPLAY_NAME, r.name) }
                if (resolver.update(r.uri, values, null, null) <= 0) return@runCatching null
                // MediaStore may adjust the name (e.g. on a clash), so report the one it kept.
                val actual = resolver.query(r.uri, arrayOf(MediaStore.MediaColumns.DISPLAY_NAME), null, null, null)
                    ?.use { c -> if (c.moveToFirst()) c.getString(0) else null } ?: r.name
                MediaRegistry.item(r.id)?.let { MediaRegistry.remember(it.copy(name = actual)) }
                mapOf("id" to r.id, "name" to actual)
            }.getOrNull()
        }
    }

    companion object {
        private const val TRASH_REQUEST = 47_201
        private const val RENAME_REQUEST = 47_202
    }
}
