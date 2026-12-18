package androidx.compose.ui.res

import androidx.compose.runtime.Composable
import org.jetbrains.compose.resources.DrawableResource

@Composable
fun painterResource(id: DrawableResource) = org.jetbrains.compose.resources.painterResource(id)
