package androidx.activity.compose

import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState

class PermissionLauncher(private val callback: (Boolean) -> Unit) {
    fun launch(permission: String) = sim.android.request(permission, callback)
}

@Composable
fun rememberLauncherForActivityResult(contract: ActivityResultContracts.RequestPermission, onResult: (Boolean) -> Unit): PermissionLauncher {
    val callback = rememberUpdatedState(onResult)
    return remember { PermissionLauncher { callback.value(it) } }
}
