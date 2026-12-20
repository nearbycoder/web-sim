package androidx.lifecycle.viewmodel.compose

import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember

@Composable
fun <T : Any> viewModel(factory: () -> T): T = remember { factory() }
