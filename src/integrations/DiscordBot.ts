import {
  ChatInputCommandInteraction,
  Client,
  EmbedBuilder,
  GatewayIntentBits,
  REST,
  Routes,
  SlashCommandBuilder,
  TextChannel,
} from 'discord.js';
import { FunaOrchestrator, ManualCooldownError } from '../core/FunaOrchestrator';
import type { FunaEvent, FunaMode } from '../types';
import type { UserRegistry } from '../users/UserRegistry';
import { Logger } from '../utils/logger';

export interface DiscordBotConfig {
  token: string;
  clientId: string;
  channelId: string;
  guildId?: string;
}

export class DiscordBot {
  private readonly client: Client;
  private readonly logger: Logger;

  constructor(
    private readonly config: DiscordBotConfig,
    private readonly orchestrator: FunaOrchestrator,
    private readonly userRegistry: UserRegistry,
    logger?: Logger,
  ) {
    this.logger = logger ?? new Logger('DiscordBot');
    this.client = new Client({
      intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildPresences,
        GatewayIntentBits.GuildMembers,
      ],
    });

    this.registerEventHandlers();
  }

  public getClient(): Client {
    return this.client;
  }

  public async start(): Promise<void> {
    await this.registerSlashCommands();
    await this.client.login(this.config.token);
  }

  public async stop(): Promise<void> {
    await this.client.destroy();
    this.logger.info('Discord bot disconnected.');
  }

  public async publishFuna(event: FunaEvent): Promise<void> {
    try {
      const channel = await this.client.channels.fetch(this.config.channelId);
      if (!channel || !channel.isTextBased() || !(channel instanceof TextChannel)) {
        this.logger.error(
          `Target channel ${this.config.channelId} is not a valid text channel or could not be fetched.`,
        );
        return;
      }

      const embed = event.isRelevant
        ? this.buildFunaEmbed(event)
        : this.buildCleanEmbed(event.artist.name, event.mode, event);

      const content =
        event.source === 'now_playing' && event.targetUserId
          ? `🎧 <@${event.targetUserId}> está escuchando...`
          : undefined;

      await channel.send({
        ...(content ? { content } : {}),
        embeds: [embed],
      });

      this.logger.info(
        event.isRelevant && event.result
          ? `Published controversy for "${event.artist.name}" to #${channel.name} via ${event.result.provider} (mode: ${event.mode}).`
          : `Published clean status for "${event.artist.name}" to #${channel.name} (mode: ${event.mode}).`,
      );
    } catch (error) {
      this.logger.error('Failed to publish FunaEvent to Discord channel:', error);
    }
  }

  private registerEventHandlers(): void {
    this.client.once('ready', () => {
      this.logger.info(`Logged into Discord as ${this.client.user?.tag ?? 'unknown'}`);
    });

    this.client.on('interactionCreate', (interaction) => {
      if (!interaction.isChatInputCommand()) return;

      switch (interaction.commandName) {
        case 'funa':
          void this.handleFunaCommand(interaction);
          break;
        case 'unirse':
          void this.handleUnirseCommand(interaction);
          break;
        case 'mute':
          void this.handleMuteCommand(interaction, true);
          break;
        case 'unmute':
          void this.handleMuteCommand(interaction, false);
          break;
        case 'salir':
          void this.handleSalirCommand(interaction);
          break;
        case 'modo':
          void this.handleModoCommand(interaction);
          break;
      }
    });
  }

  private async registerSlashCommands(): Promise<void> {
    const funaCommand = new SlashCommandBuilder()
      .setName('funa')
      .setDescription('Busca polémicas, controversias o postura pública de un artista.')
      .addStringOption((option) =>
        option
          .setName('artista')
          .setDescription('Nombre del artista a investigar')
          .setRequired(true)
          .setMinLength(1)
          .setMaxLength(100),
      )
      .addStringOption((option) =>
        option
          .setName('modo')
          .setDescription('Sobreescribe tu modo actual para esta consulta')
          .setRequired(false)
          .addChoices(
            { name: 'Normal (Polémicas y funas generales)', value: 'normal' },
            { name: 'Israel (Postura pública sobre Israel / boicot)', value: 'israel' },
          ),
      );

    const unirseCommand = new SlashCommandBuilder()
      .setName('unirse')
      .setDescription('Activa el monitoreo automático de tu Spotify en Discord.');

    const muteCommand = new SlashCommandBuilder()
      .setName('mute')
      .setDescription('Pausa temporalmente el monitoreo de tu Spotify.');

    const unmuteCommand = new SlashCommandBuilder()
      .setName('unmute')
      .setDescription('Reanuda el monitoreo de tu Spotify.');

    const salirCommand = new SlashCommandBuilder()
      .setName('salir')
      .setDescription('Elimina tu registro y deja de monitorear tu Spotify.');

    const modoCommand = new SlashCommandBuilder()
      .setName('modo')
      .setDescription('Cambia el enfoque de las búsquedas automáticas y de /funa para ti.')
      .addStringOption((option) =>
        option
          .setName('modo')
          .setDescription('Elige el modo de investigación')
          .setRequired(true)
          .addChoices(
            { name: 'Polémicas y funas generales', value: 'normal' },
            { name: 'Postura pública sobre Israel / boicot', value: 'israel' },
          ),
      );

    const rest = new REST({ version: '10' }).setToken(this.config.token);
    const body = [
      funaCommand.toJSON(),
      unirseCommand.toJSON(),
      muteCommand.toJSON(),
      unmuteCommand.toJSON(),
      salirCommand.toJSON(),
      modoCommand.toJSON(),
    ];

    if (this.config.guildId) {
      await rest.put(
        Routes.applicationGuildCommands(this.config.clientId, this.config.guildId),
        { body },
      );
      this.logger.info(`Registered ${body.length} slash commands in guild ${this.config.guildId}`);
    } else {
      await rest.put(Routes.applicationCommands(this.config.clientId), { body });
      this.logger.info(`Registered ${body.length} slash commands globally.`);
    }
  }

  private async handleUnirseCommand(interaction: ChatInputCommandInteraction): Promise<void> {
    const { user, alreadyActive } = await this.userRegistry.join(interaction.user.id);

    const reminder =
      'Recuerda tener **Spotify vinculado** a tu perfil de Discord (con *"Mostrar Spotify como estado"* activado) y **no estar en modo Invisible**.';

    if (alreadyActive) {
      await interaction.reply({
        content: `✅ Ya estás registrado y activo en **wtHAIL** (modo actual: \`${user.mode}\`${user.muted ? ', actualmente pausado con `/mute`' : ''}).\n${reminder}`,
        ephemeral: true,
      });
      return;
    }

    await interaction.reply({
      content: `🎧 ¡Te uniste a **wtHAIL**! Tu monitoreo está activo en modo \`${user.mode}\`.\n${reminder}`,
      ephemeral: true,
    });
  }

  private async handleMuteCommand(
    interaction: ChatInputCommandInteraction,
    muted: boolean,
  ): Promise<void> {
    const updated = await this.userRegistry.setMuted(interaction.user.id, muted);
    if (!updated) {
      await interaction.reply({
        content: '⚠️ No estás registrado en **wtHAIL**. Usa `/unirse` primero.',
        ephemeral: true,
      });
      return;
    }

    await interaction.reply({
      content: muted
        ? '🔇 Monitoreo pausado. Usa `/unmute` cuando quieras volver a activarlo.'
        : '🔊 Monitoreo reanudado. ¡Seguiremos atentos a lo que escuchas!',
      ephemeral: true,
    });
  }

  private async handleSalirCommand(interaction: ChatInputCommandInteraction): Promise<void> {
    const removed = await this.userRegistry.leave(interaction.user.id);
    if (!removed) {
      await interaction.reply({
        content: 'ℹ️ No estabas registrado en **wtHAIL**.',
        ephemeral: true,
      });
      return;
    }

    await interaction.reply({
      content: '👋 Has salido de **wtHAIL** y se ha borrado tu historial de usuario.',
      ephemeral: true,
    });
  }

  private async handleModoCommand(interaction: ChatInputCommandInteraction): Promise<void> {
    const mode = interaction.options.getString('modo', true) as FunaMode;
    const updated = await this.userRegistry.setMode(interaction.user.id, mode);

    if (!updated) {
      await interaction.reply({
        content: '⚠️ No estás registrado en **wtHAIL**. Usa `/unirse` primero para configurar tu modo.',
        ephemeral: true,
      });
      return;
    }

    const modeLabel =
      mode === 'israel'
        ? 'Postura pública sobre Israel / boicot (`israel`)'
        : 'Polémicas y funas generales (`normal`)';

    await interaction.reply({
      content: `🎛️ Tu modo de **wtHAIL** se actualizó a: **${modeLabel}**.`,
      ephemeral: true,
    });
  }

  private async handleFunaCommand(interaction: ChatInputCommandInteraction): Promise<void> {
    const artistName = interaction.options.getString('artista', true).trim();
    const modeOverride = interaction.options.getString('modo') as FunaMode | null;

    await interaction.deferReply();

    try {
      const outcome = await this.orchestrator.handleManualFuna(
        artistName,
        interaction.user.id,
        interaction.user.tag,
        modeOverride ?? undefined,
      );

      if (!outcome.relevant) {
        const cleanEmbed = this.buildCleanEmbed(outcome.artistName, outcome.mode);
        await interaction.editReply({ embeds: [cleanEmbed] });
        return;
      }

      const embed = this.buildFunaEmbed(outcome.event);
      await interaction.editReply({ embeds: [embed] });
    } catch (error) {
      if (error instanceof ManualCooldownError) {
        await interaction.editReply({
          content: `⏳ Calma, espera **${error.remainingSeconds}s** antes de usar \`/funa\` otra vez.`,
        });
        return;
      }

      this.logger.error(`Error handling /funa for "${artistName}":`, error);
      await interaction.editReply({
        content:
          '❌ Ocurrió un error al consultar los motores de búsqueda. Revisa los logs del bot.',
      });
    }
  }

  private buildCleanEmbed(artistName: string, mode: FunaMode, event?: FunaEvent): EmbedBuilder {
    const statusMessage =
      mode === 'israel'
        ? 'No encontré postura pública clara de este artista sobre el tema. Clean por ahora, congrats!'
        : 'Pues... o el artista es muy irrelevante o está clean, congrats!';

    const isNowPlaying = event?.source === 'now_playing';
    const headerLabel = isNowPlaying
      ? `🎧 wtHAIL • Now Playing (${mode})`
      : `✨ wtHAIL • /funa (${mode})`;

    const descriptionLines: string[] = [];
    if (isNowPlaying && event?.track) {
      const trackLabel = event.track.externalUrl
        ? `[${event.track.name}](${event.track.externalUrl})`
        : `**${event.track.name}**`;
      descriptionLines.push(`🎵 **Sonando ahora:** ${trackLabel} — *${event.track.albumName}*`, '');
    }
    descriptionLines.push(statusMessage);

    const embed = new EmbedBuilder()
      .setColor(0x2ed573)
      .setAuthor({ name: headerLabel })
      .setTitle(this.truncate(artistName, 250))
      .setDescription(descriptionLines.join('\n'))
      .setFooter({ text: 'wtHAIL • What The Hell Am I Listening To?' })
      .setTimestamp(event?.timestamp);

    if (isNowPlaying && event?.track?.albumImageUrl) {
      embed.setThumbnail(event.track.albumImageUrl);
    }

    return embed;
  }

  private buildFunaEmbed(event: FunaEvent): EmbedBuilder {
    const result = event.result!;
    const isNowPlaying = event.source === 'now_playing';
    const accentColor = isNowPlaying ? 0xff4757 : 0xffa502;

    const headerLabel = isNowPlaying
      ? `🎧 wtHAIL • Now Playing (${event.mode})`
      : `🔍 wtHAIL • /funa (${event.mode}) — por ${event.requestedBy?.tag ?? 'usuario'}`;

    const descriptionLines: string[] = [];
    if (isNowPlaying && event.track) {
      const trackLabel = event.track.externalUrl
        ? `[${event.track.name}](${event.track.externalUrl})`
        : `**${event.track.name}**`;
      descriptionLines.push(`🎵 **Sonando ahora:** ${trackLabel} — *${event.track.albumName}*`);
    }

    if (result.snippet) {
      descriptionLines.push('', result.snippet);
    }

    const embed = new EmbedBuilder()
      .setColor(accentColor)
      .setAuthor({ name: headerLabel })
      .setTitle(this.truncate(result.title, 250))
      .setURL(result.url)
      .setDescription(this.truncate(descriptionLines.join('\n'), 4000))
      .addFields(
        { name: 'Artista investigado', value: event.artist.name, inline: true },
        { name: 'Fuente', value: result.displayLink || 'Web', inline: true },
        { name: 'Motor', value: result.provider, inline: true },
      )
      .setFooter({ text: 'wtHAIL • What The Hell Am I Listening To?' })
      .setTimestamp(event.timestamp);

    if (isNowPlaying && event.track?.albumImageUrl) {
      embed.setThumbnail(event.track.albumImageUrl);
    }

    return embed;
  }

  private truncate(text: string, maxLength: number): string {
    if (text.length <= maxLength) return text;
    return `${text.slice(0, maxLength - 3)}...`;
  }
}
