package com.nearbycoder.thumbpotato.ui.components

import androidx.compose.foundation.layout.*
import androidx.compose.material3.TextButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import com.nearbycoder.thumbpotato.domain.Game
import com.nearbycoder.thumbpotato.ui.theme.Thumb

@Composable
fun CoverGrid(games: List<Game>, isWide: Boolean, onOpen: (Game) -> Unit, contentPadding: PaddingValues) {
    Column(Modifier.padding(contentPadding)) {
        games.forEach { game ->
            TextButton(onClick = { onOpen(game) }) { Text(game.name, color = Thumb.colors.accent) }
        }
    }
}
