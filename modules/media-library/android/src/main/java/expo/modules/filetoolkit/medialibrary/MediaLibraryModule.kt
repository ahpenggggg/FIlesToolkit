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

/** A move to Trash in progress: [batches] still to confirm (the first is showing), [moved] ids already in Trash. */
private class PendingTrash(val promise: Promise, val batches: ArrayDeque<List<Pair<String, Uri>>>) {
    val moved = ArrayList<String>()
}

/** A rename waiting for the system's write confirmation: [left] still to do, [done] already renamed. */
private class PendingRename(val promise: Promise, val left: List<Rename>, val done: List<Map<String, String>>)

/** Shared photo/video library access: folder tree, permission (iOS) and the system Trash. */
class MediaLibraryModule : Module() {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private var pendingTrash: PendingTrash? = null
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

        // Moves items to the system Trash. Android takes at most TRASH_BATCH items per request (targetSdk 36+),
        // so bigger selections are confirmed batch by batch. Resolves the ids moved; stops at the first cancel.
        AsyncFunction("trash") { ids: List<String>, promise: Promise ->
            val items = ids.mapNotNull { id -> MediaRegistry.uriOf(id)?.let { id to it } }
            if (items.isEmpty()) {
                promise.resolve(emptyList<String>())
                return@AsyncFunction
            }
            pendingTrash?.promise?.reject("E_TRASH", "Another move to Trash took its place", null)
            pendingTrash = PendingTrash(promise, ArrayDeque(items.chunked(TRASH_BATCH)))
            nextTrashBatch()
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
                val p = pendingTrash ?: return@OnActivityResult
                val batch = p.batches.removeFirst()
                if (payload.resultCode == Activity.RESULT_OK) {
                    p.moved += batch.map { it.first }
                    nextTrashBatch()
                } else {
                    pendingTrash = null
                    p.promise.resolve(p.moved.toList())
                }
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

    /** Shows the system confirmation for the next batch, or resolves with everything moved once none are left. */
    private fun nextTrashBatch() {
        val p = pendingTrash ?: return
        val batch = p.batches.firstOrNull()
        if (batch == null) {
            pendingTrash = null
            p.promise.resolve(p.moved.toList())
            return
        }
        fun fail(e: Exception?) {
            pendingTrash = null
            // Keep what was already moved; report an error only if nothing was.
            if (p.moved.isNotEmpty()) p.promise.resolve(p.moved.toList()) else p.promise.reject("E_TRASH", e?.message ?: "No activity to show the confirmation", e)
        }
        val activity = appContext.currentActivity ?: return fail(null)
        val sender = try {
            MediaStore.createTrashRequest(ctx.contentResolver, batch.map { it.second }, true).intentSender
        } catch (e: Exception) {
            return fail(e)
        }
        activity.runOnUiThread {
            try {
                activity.startIntentSenderForResult(sender, TRASH_REQUEST, null, 0, 0, 0)
            } catch (e: Exception) {
                fail(e)
            }
        }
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
        /** Most items Android takes in one trash request (targetSdk 36+). */
        private const val TRASH_BATCH = 2000
    }
}
