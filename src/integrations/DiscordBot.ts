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
import type { FunaEvent } from '../types';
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
    logger?: Logger,
  ) {
    this.logger = logger ?? new Logger('DiscordBot');
    this.client = new Client({
      intents: [GatewayIntentBits.Guilds],
    });

    this.registerEventHandlers();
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

      const embed = this.buildFunaEmbed(event);
      await channel.send({ embeds: [embed] });
      this.logger.info(
        `Published controversy for "${event.artist.name}" to #${channel.name} via ${event.result.provider}.`,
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
      if (interaction.commandName === 'funa') {
        void this.handleFunaCommand(interaction);
      }
    });
  }

  private async registerSlashCommands(): Promise<void> {
    const funaCommand = new SlashCommandBuilder()
      .setName('funa')
      .setDescription('Busca polémicas, controversias o escándalos de un artista.')
      .addStringOption((option) =>
        option
          .setName('artista')
          .setDescription('Nombre del artista a investigar')
          .setRequired(true)
          .setMinLength(1)
          .setMaxLength(100),
      );

    const rest = new REST({ version: '10' }).setToken(this.config.token);
    const body = [funaCommand.toJSON()];

    if (this.config.guildId) {
      await rest.put(
        Routes.applicationGuildCommands(this.config.clientId, this.config.guildId),
        { body },
      );
      this.logger.info(`Registered /funa command in guild ${this.config.guildId}`);
    } else {
      await rest.put(Routes.applicationCommands(this.config.clientId), { body });
      this.logger.info('Registered /funa command globally.');
    }
  }

  private async handleFunaCommand(interaction: ChatInputCommandInteraction): Promise<void> {
    const artistName = interaction.options.getString('artista', true).trim();

    await interaction.deferReply();

    try {
      const event = await this.orchestrator.handleManualFuna(
        artistName,
        interaction.user.id,
        interaction.user.tag,
      );

      if (!event) {
        await interaction.editReply({
          content: `No encontré polémicas o controversias relevantes para **${artistName}**.`,
        });
        return;
      }

      const embed = this.buildFunaEmbed(event);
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

  private buildFunaEmbed(event: FunaEvent): EmbedBuilder {
    const isNowPlaying = event.source === 'now_playing';
    const accentColor = isNowPlaying ? 0xff4757 : 0xffa502;

    const headerLabel = isNowPlaying
      ? '🎧 wtHIAL • Now Playing'
      : `🔍 wtHIAL • /funa (por ${event.requestedBy?.tag ?? 'usuario'})`;

    const descriptionLines: string[] = [];
    if (isNowPlaying && event.track) {
      const trackLabel = event.track.externalUrl
        ? `[${event.track.name}](${event.track.externalUrl})`
        : `**${event.track.name}**`;
      descriptionLines.push(`🎵 **Sonando ahora:** ${trackLabel} — *${event.track.albumName}*`);
    }

    if (event.result.snippet) {
      descriptionLines.push('', event.result.snippet);
    }

    const embed = new EmbedBuilder()
      .setColor(accentColor)
      .setAuthor({ name: headerLabel })
      .setTitle(this.truncate(event.result.title, 250))
      .setURL(event.result.url)
      .setDescription(this.truncate(descriptionLines.join('\n'), 4000))
      .addFields(
        { name: 'Artista investigado', value: event.artist.name, inline: true },
        { name: 'Fuente', value: event.result.displayLink || 'Web', inline: true },
        { name: 'Motor', value: event.result.provider, inline: true },
      )
      .setFooter({ text: 'wtHIAL • What The Hell Am I Listening' })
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
